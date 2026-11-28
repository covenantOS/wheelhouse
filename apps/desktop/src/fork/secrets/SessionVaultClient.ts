/**
 * The desktop client for Keystone's session vault routes (`KEYSTONE_SESSION_VAULT_ROUTES`).
 * `withSession` opens the sealed state in this process only and re-seals what the callback
 * returns. Ciphertext moves only inside checkout and check-in; metadata sync is a separate pull.
 */
import {
  KEYSTONE_SESSION_VAULT_ROUTES,
  SessionCheckinResult,
  SessionCheckoutResult,
  DeviceKey as DeviceKeySchema,
  SessionVaultEntry,
  type DeviceKey,
  type SessionCheckinRequest,
  type SessionCheckoutRequest,
  type SessionLease,
  type SessionStatePlain,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { openSession, sealSession, type DeviceKeyPair } from "./sessionVaultCrypto.ts";

export interface VaultTransport {
  readonly request: (method: "GET" | "POST", route: string, body?: unknown) => Promise<unknown>;
}

export const makeFetchTransport = (
  baseUrl: string,
  token: string,
  fetcher: typeof fetch = fetch,
): VaultTransport => ({
  request: async (method, route, body) => {
    const url = new URL(route, baseUrl);
    if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
      throw new Error("The session vault needs https.");
    }
    const response = await fetcher(url, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`The session vault answered ${response.status}.`);
    return response.json();
  },
});

const decodeCheckout = Schema.decodeUnknownSync(SessionCheckoutResult);
const decodeCheckin = Schema.decodeUnknownSync(SessionCheckinResult);
const decodeEntries = Schema.decodeUnknownSync(Schema.Array(SessionVaultEntry));
const decodeDevices = Schema.decodeUnknownSync(Schema.Array(DeviceKeySchema));

export interface SessionVaultClient {
  readonly registerDevice: (device: DeviceKey) => Promise<void>;
  readonly list: () => Promise<ReadonlyArray<SessionVaultEntry>>;
  readonly devices: (
    client: SessionCheckoutRequest["client"],
    site: SessionCheckoutRequest["site"],
  ) => Promise<ReadonlyArray<DeviceKey>>;
  readonly checkout: (request: SessionCheckoutRequest) => Promise<SessionCheckoutResult>;
  readonly renew: (leaseId: SessionLease["leaseId"], leaseMs: number) => Promise<void>;
  readonly checkin: (request: SessionCheckinRequest) => Promise<SessionCheckinResult>;
}

export const makeSessionVaultClient = (transport: VaultTransport): SessionVaultClient => ({
  registerDevice: async (device) => {
    await transport.request("POST", KEYSTONE_SESSION_VAULT_ROUTES.registerDevice, device);
  },
  list: async () =>
    decodeEntries(await transport.request("GET", KEYSTONE_SESSION_VAULT_ROUTES.list)),
  devices: async (client, site) =>
    decodeDevices(
      await transport.request(
        "GET",
        `${KEYSTONE_SESSION_VAULT_ROUTES.devices}?client=${encodeURIComponent(client)}&site=${encodeURIComponent(site)}`,
      ),
    ),
  checkout: async (request) =>
    decodeCheckout(
      await transport.request("POST", KEYSTONE_SESSION_VAULT_ROUTES.checkout, request),
    ),
  renew: async (leaseId, leaseMs) => {
    await transport.request("POST", KEYSTONE_SESSION_VAULT_ROUTES.renew, { leaseId, leaseMs });
  },
  checkin: async (request) =>
    decodeCheckin(await transport.request("POST", KEYSTONE_SESSION_VAULT_ROUTES.checkin, request)),
});

export type WithSessionOutcome =
  | { readonly _tag: "Done"; readonly version: number }
  | { readonly _tag: "Held"; readonly holder: string }
  | { readonly _tag: "NeedsApproval"; readonly approvers: ReadonlyArray<string> }
  | { readonly _tag: "Denied"; readonly reason: string }
  | { readonly _tag: "VersionConflict"; readonly currentVersion: number }
  | { readonly _tag: "LeaseExpired" };

export interface WithSessionInput {
  readonly client: SessionCheckoutRequest["client"];
  readonly site: SessionCheckoutRequest["site"];
  readonly purpose: string;
  readonly leaseMs: number;
  readonly device: DeviceKeyPair;
  readonly recipients?: ReadonlyArray<Pick<DeviceKey, "id" | "publicKey">>;
  readonly now: () => string;
}

const EMPTY_STATE: SessionStatePlain = { cookies: [], origins: [] };

/**
 * Checks a session out, opens it, runs `run` with the plain state, and checks the returned state
 * back in as the next version sealed to `recipients` (default: every device Keystone has granted
 * this client and site) and this device. A callback that returns
 * null releases the lease without storing. The plain state never leaves `run`'s scope.
 */
export const withSession = async (
  client: SessionVaultClient,
  input: WithSessionInput,
  run: (state: SessionStatePlain, lease: SessionLease) => Promise<SessionStatePlain | null>,
): Promise<WithSessionOutcome> => {
  const checkedOut = await client.checkout({
    client: input.client,
    site: input.site,
    deviceKeyId: input.device.id,
    purpose: input.purpose as never,
    leaseMs: input.leaseMs as never,
  });
  if (checkedOut._tag === "Held") return { _tag: "Held", holder: checkedOut.holder };
  if (checkedOut._tag === "NeedsApproval") {
    return { _tag: "NeedsApproval", approvers: checkedOut.approvers };
  }
  if (checkedOut._tag === "Denied") return { _tag: "Denied", reason: checkedOut.reason };
  const { lease, envelope } = checkedOut;
  let next: SessionStatePlain | null = null;
  try {
    const opened = envelope === null ? EMPTY_STATE : await openSession(envelope, input.device);
    next = await run(opened, lease);
  } catch (error) {
    await client
      .checkin({ leaseId: lease.leaseId, baseVersion: lease.baseVersion, envelope: null })
      .catch(() => undefined);
    throw error;
  }
  if (next === null) {
    await client.checkin({
      leaseId: lease.leaseId,
      baseVersion: lease.baseVersion,
      envelope: null,
    });
    return { _tag: "Done", version: lease.baseVersion };
  }
  const granted = input.recipients ?? (await client.devices(input.client, input.site));
  const recipients = [
    ...granted.filter(
      (recipient) =>
        recipient.id !== input.device.id &&
        !("revokedAt" in recipient && recipient.revokedAt !== null),
    ),
    { id: input.device.id, publicKey: input.device.publicKey },
  ];
  const sealed = await sealSession({
    client: input.client,
    site: input.site,
    version: lease.baseVersion + 1,
    state: next,
    recipients,
    sealedBy: input.device.id,
    sealedAt: input.now(),
  });
  const result = await client.checkin({
    leaseId: lease.leaseId,
    baseVersion: lease.baseVersion,
    envelope: sealed,
  });
  if (result._tag === "Stored") return { _tag: "Done", version: result.version };
  if (result._tag === "VersionConflict") {
    return { _tag: "VersionConflict", currentVersion: result.currentVersion };
  }
  if (result._tag === "LeaseExpired") return { _tag: "LeaseExpired" };
  return { _tag: "Done", version: lease.baseVersion };
};
