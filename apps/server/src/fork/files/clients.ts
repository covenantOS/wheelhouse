/**
 * Origin to client for the download sorter: Keystone's client list, matched against the page's
 * host. Rules Will teaches with "Move" beat this on the desktop; this only fills the gap before
 * he has taught one.
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  KeystoneGateway,
  layer as keystoneLayer,
  type KeystoneGatewayService,
} from "../secrets/keystone.ts";

export interface ClientEntry {
  readonly slug: string;
  readonly name: string;
}

const NOISE = /\b(llc|inc|co|corp|company|the|and|of|services|service|group)\b/g;
const squash = (text: string): string =>
  text
    .toLowerCase()
    .replace(NOISE, "")
    .replace(/[^a-z0-9]/g, "");

const SHARED_HOST_LABELS = new Set([
  "www",
  "app",
  "my",
  "go",
  "web",
  "portal",
  "login",
  "secure",
  "m",
]);

const hostCore = (host: string): string => {
  const labels = host
    .toLowerCase()
    .split(".")
    .filter((label) => !SHARED_HOST_LABELS.has(label));
  return squash(labels.length >= 2 ? labels.slice(0, -1).join("") : (labels[0] ?? ""));
};

/** The client whose slug or name matches the host, or null. */
export const matchClient = (host: string, clients: ReadonlyArray<ClientEntry>): string | null => {
  const core = hostCore(host);
  if (core.length < 4) return null;
  const scored = clients
    .map((client) => {
      const candidates = [squash(client.slug), squash(client.name)].filter(
        (entry) => entry.length >= 4,
      );
      const best = Math.max(
        0,
        ...candidates.map((candidate) =>
          candidate === core ? 3 : candidate.includes(core) || core.includes(candidate) ? 1 : 0,
        ),
      );
      return { slug: client.slug, score: best };
    })
    .filter((entry) => entry.score > 0)
    .toSorted((a, b) => b.score - a.score);
  if (scored.length === 0) return null;
  if (scored.length > 1 && scored[0]?.score === scored[1]?.score) return null;
  return scored[0]?.slug ?? null;
};

const CACHE_MS = 10 * 60_000;

const makeClientDirectory = (keystone: KeystoneGatewayService, now: () => number = Date.now) => {
  let cached: { at: number; clients: ReadonlyArray<ClientEntry> } | null = null;
  const clients = Effect.gen(function* () {
    if (cached !== null && now() - cached.at < CACHE_MS) return cached.clients;
    const raw = yield* keystone.call("clients_list", {}).pipe(Effect.orElseSucceed(() => []));
    const list = (Array.isArray(raw) ? raw : []).flatMap((entry): ClientEntry[] =>
      typeof entry === "object" &&
      entry !== null &&
      typeof (entry as { slug?: unknown }).slug === "string"
        ? [
            {
              slug: (entry as { slug: string }).slug,
              name: String((entry as { name?: unknown }).name ?? (entry as { slug: string }).slug),
            },
          ]
        : [],
    );
    if (list.length > 0) cached = { at: now(), clients: list };
    return list;
  });
  return {
    clients,
    clientForOrigin: (origin: string) =>
      Effect.map(clients, (list) => {
        try {
          return matchClient(new URL(origin).hostname, list);
        } catch {
          return null;
        }
      }),
  };
};

export type ClientDirectoryService = ReturnType<typeof makeClientDirectory>;

/** One shared directory, so the routes and the Lewis sorter reuse the same ten-minute cache. */
export class ClientDirectory extends Context.Service<ClientDirectory, ClientDirectoryService>()(
  "t3/fork/files/clients/ClientDirectory",
) {}

export const layerClientDirectory = Layer.effect(
  ClientDirectory,
  Effect.gen(function* () {
    return ClientDirectory.of(makeClientDirectory(yield* KeystoneGateway));
  }),
).pipe(Layer.provide(keystoneLayer));
