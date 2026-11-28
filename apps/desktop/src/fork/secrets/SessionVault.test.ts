import { describe, expect, it } from "vite-plus/test";

import {
  KEYSTONE_SESSION_VAULT_ROUTES,
  type DeviceKey,
  type SessionCheckinRequest,
  type SessionCheckoutRequest,
  type SessionStatePlain,
} from "@t3tools/contracts";

import {
  generateDeviceKey,
  openSession,
  sealSession,
  SealedSessionError,
} from "./sessionVaultCrypto.ts";
import { makeSessionVaultClient, withSession, type VaultTransport } from "./SessionVaultClient.ts";

const COOKIE_SECRET = "sid=super-secret-cookie-value-9f3a";
const STATE: SessionStatePlain = {
  cookies: [
    {
      name: "sid",
      value: COOKIE_SECRET,
      domain: ".buildertrend.test",
      path: "/",
      expires: 1_900_000_000,
      httpOnly: true,
      secure: true,
      sameSite: "Lax",
    },
  ],
  origins: [
    {
      origin: "https://app.buildertrend.test" as never,
      localStorage: [{ name: "token", value: "ls-secret-value-77" }],
    },
  ],
};
const CLIENT = "kincaid-electric" as never;
const SITE = "app.buildertrend.test" as never;
const device = (id: string) => generateDeviceKey(id as DeviceKey["id"]);
type Device = Awaited<ReturnType<typeof device>>;
const AT = "2026-11-17T12:00:00.000Z";

describe("sealed sessions", () => {
  it("round-trips for every granted device and for none other", async () => {
    const a = await device("dev_a");
    const b = await device("dev_b");
    const c = await device("dev_c");
    const envelope = await sealSession({
      client: CLIENT,
      site: SITE,
      version: 3,
      state: STATE,
      recipients: [a, b],
      sealedBy: a.id,
      sealedAt: AT,
    });
    expect(await openSession(envelope, a)).toEqual(STATE);
    expect(await openSession(envelope, b)).toEqual(STATE);
    await expect(openSession(envelope, c)).rejects.toThrow(SealedSessionError);
    const serialized = JSON.stringify(envelope);
    expect(serialized).not.toContain(COOKIE_SECRET);
    expect(serialized).not.toContain("ls-secret-value-77");
    expect(envelope.algorithm).toBe("x25519-hkdf-sha256+aes-256-gcm");
  });

  it("is bound to its client, site and version and detects tampering", async () => {
    const a = await device("dev_a");
    const envelope = await sealSession({
      client: CLIENT,
      site: SITE,
      version: 1,
      state: STATE,
      recipients: [a],
      sealedBy: a.id,
      sealedAt: AT,
    });
    await expect(openSession({ ...envelope, version: 2 }, a)).rejects.toThrow(SealedSessionError);
    await expect(openSession({ ...envelope, client: "other-client" as never }, a)).rejects.toThrow(
      SealedSessionError,
    );
    const flipped = Buffer.from(envelope.ciphertext, "base64");
    flipped[0] = (flipped[0] ?? 0) ^ 1;
    await expect(
      openSession({ ...envelope, ciphertext: flipped.toString("base64") }, a),
    ).rejects.toThrow(SealedSessionError);
    const other = await device("dev_a");
    await expect(openSession(envelope, other)).rejects.toThrow(SealedSessionError);
  });

  it("uses fresh keys and nonces each seal", async () => {
    const a = await device("dev_a");
    const one = await sealSession({
      client: CLIENT,
      site: SITE,
      version: 1,
      state: STATE,
      recipients: [a],
      sealedBy: a.id,
      sealedAt: AT,
    });
    const two = await sealSession({
      client: CLIENT,
      site: SITE,
      version: 1,
      state: STATE,
      recipients: [a],
      sealedBy: a.id,
      sealedAt: AT,
    });
    expect(one.nonce).not.toBe(two.nonce);
    expect(one.ciphertext).not.toBe(two.ciphertext);
    expect(one.wrappedKeys[0]?.ephemeralPublicKey).not.toBe(two.wrappedKeys[0]?.ephemeralPublicKey);
  });
});

const fakeKeystone = () => {
  const stored: { version: number; envelope: unknown; lease: { id: string; base: number } | null } =
    { version: 0, envelope: null, lease: null };
  const wire: string[] = [];
  const transport: VaultTransport = {
    request: async (method, route, body) => {
      wire.push(JSON.stringify({ method, route, body }));
      if (route === KEYSTONE_SESSION_VAULT_ROUTES.checkout) {
        const request = body as SessionCheckoutRequest;
        if (stored.lease !== null)
          return { _tag: "Held", holder: "holder@example.com", expiresAt: AT };
        stored.lease = { id: "lease_1", base: stored.version };
        return {
          _tag: "CheckedOut",
          lease: {
            leaseId: "lease_1",
            client: request.client,
            site: request.site,
            baseVersion: stored.version,
            deviceKeyId: request.deviceKeyId,
            grantedAt: AT,
            expiresAt: AT,
          },
          envelope: stored.envelope,
        };
      }
      if (route === KEYSTONE_SESSION_VAULT_ROUTES.checkin) {
        const request = body as SessionCheckinRequest;
        const held = stored.lease;
        stored.lease = null;
        if (held === null) return { _tag: "LeaseExpired" };
        if (request.envelope === null) return { _tag: "Released" };
        if (request.baseVersion !== stored.version)
          return { _tag: "VersionConflict", currentVersion: stored.version };
        stored.version += 1;
        stored.envelope = request.envelope;
        return { _tag: "Stored", version: stored.version };
      }
      return [];
    },
  };
  return { stored, wire, transport };
};

describe("withSession", () => {
  const input = (dev: Device) => ({
    client: CLIENT,
    site: SITE,
    purpose: "pull jobs",
    leaseMs: 600_000,
    device: dev,
    recipients: [],
    now: () => AT,
  });

  it("checks out, opens, runs and re-seals, and Keystone only ever sees ciphertext", async () => {
    const keystone = fakeKeystone();
    const dev = await device("dev_a");
    const client = makeSessionVaultClient(keystone.transport);
    const first = await withSession(client, input(dev), async (state) => {
      expect(state).toEqual({ cookies: [], origins: [] });
      return STATE;
    });
    expect(first).toEqual({ _tag: "Done", version: 1 });
    let seen: SessionStatePlain | null = null;
    const second = await withSession(client, input(dev), async (state) => {
      seen = state;
      return {
        ...state,
        cookies: state.cookies.map((cookie) => ({
          ...cookie,
          value: "sid=refreshed-cookie-value",
        })),
      };
    });
    expect(second).toEqual({ _tag: "Done", version: 2 });
    expect(seen).toEqual(STATE);
    const everything = keystone.wire.join("\n") + JSON.stringify(keystone.stored);
    expect(everything).not.toContain(COOKIE_SECRET);
    expect(everything).not.toContain("refreshed-cookie-value");
    expect(everything).not.toContain("ls-secret-value-77");
    expect((await openSession(keystone.stored.envelope as never, dev)).cookies[0]?.value).toBe(
      "sid=refreshed-cookie-value",
    );
  });

  it("reports a held session and releases the lease when the run throws", async () => {
    const keystone = fakeKeystone();
    const dev = await device("dev_a");
    const client = makeSessionVaultClient(keystone.transport);
    await expect(
      withSession(client, input(dev), async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(keystone.stored.lease).toBeNull();
    keystone.stored.lease = { id: "other", base: 0 };
    expect(await withSession(client, input(dev), async () => STATE)).toEqual({
      _tag: "Held",
      holder: "holder@example.com",
    });
  });

  it("returns a version conflict when the base moved", async () => {
    const keystone = fakeKeystone();
    const dev = await device("dev_a");
    const client = makeSessionVaultClient(keystone.transport);
    const outcome = await withSession(client, input(dev), async () => {
      keystone.stored.version = 5;
      return STATE;
    });
    expect(outcome).toEqual({ _tag: "VersionConflict", currentVersion: 5 });
  });

  it("wraps the new version to every granted device", async () => {
    const keystone = fakeKeystone();
    const a = await device("dev_a");
    const b = await device("dev_b");
    const client = makeSessionVaultClient(keystone.transport);
    await withSession(
      client,
      { ...input(a), recipients: [{ id: b.id, publicKey: b.publicKey }] },
      async () => STATE,
    );
    expect(await openSession(keystone.stored.envelope as never, b)).toEqual(STATE);
    expect(await openSession(keystone.stored.envelope as never, a)).toEqual(STATE);
  });

  it("asks Keystone which devices are granted when the caller names none", async () => {
    const keystone = fakeKeystone();
    const a = await device("dev_a");
    const b = await device("dev_b");
    const revoked = await device("dev_c");
    const asked: string[] = [];
    const granted = (key: Device, revokedAt: string | null) => ({
      id: key.id,
      label: key.id,
      keystoneUser: "holder@example.com",
      publicKey: key.publicKey,
      registeredAt: AT,
      revokedAt,
    });
    const transport: VaultTransport = {
      request: async (method, route, body) => {
        if (method === "GET" && route.startsWith(KEYSTONE_SESSION_VAULT_ROUTES.devices)) {
          asked.push(route);
          return [granted(b, null), granted(revoked, AT)];
        }
        return keystone.transport.request(method, route, body);
      },
    };
    const { recipients: _unused, ...rest } = input(a);
    await withSession(makeSessionVaultClient(transport), rest, async () => STATE);
    expect(asked).toEqual([
      `${KEYSTONE_SESSION_VAULT_ROUTES.devices}?client=${CLIENT}&site=${SITE}`,
    ]);
    expect(await openSession(keystone.stored.envelope as never, b)).toEqual(STATE);
    await expect(openSession(keystone.stored.envelope as never, revoked)).rejects.toThrow();
  });
});
