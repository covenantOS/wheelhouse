import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { describe } from "vite-plus/test";

import type { KeystoneGatewayService } from "../secrets/keystone.ts";
import { make as makeJobs } from "../secrets/SecretJobs.ts";
import { matchClient } from "./clients.ts";
import { describePath, makeFiles } from "./FilesService.ts";
import { isPrivateAddress, fetchPublicDocument } from "./urlRead.ts";

const sandbox = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const base = yield* fs.makeTempDirectoryScoped({ prefix: "slpb-l14-files-" });
  const slp = path.join(base, "SLP Files");
  const downloads = path.join(base, "Downloads");
  const secret = path.join(base, "elsewhere");
  const invoices = path.join(slp, "kincaid-electric", "Panel upgrade", "Invoices");
  const other = path.join(slp, "Personal", "General", "Other");
  for (const dir of [invoices, other, downloads, secret]) {
    yield* fs.makeDirectory(dir, { recursive: true });
  }
  yield* fs.writeFileString(
    path.join(invoices, "2026-11-16 invoice-1042.csv"),
    "n,total\nPanel,1250\n",
  );
  yield* fs.writeFileString(path.join(other, "2026-11-16 notes.txt"), "hello");
  yield* fs.writeFileString(path.join(secret, "id_rsa"), "PRIVATE");
  yield* fs.symlink(secret, path.join(downloads, "link"));
  const roots = { slpFiles: slp, downloads, extra: [] };
  return { base, slp, downloads, secret, roots, env: { fs, path }, path };
});

const keystone = (calls: Array<[string, unknown]>): KeystoneGatewayService => ({
  configured: true,
  call: (name, args) => {
    calls.push([name, args]);
    return Effect.succeed({ upload_url: "https://upload.example.test/session-secret", name: "x" });
  },
});

describe("matchClient", () => {
  const clients = [
    { slug: "acme-electric", name: "Acme Electric LLC" },
    { slug: "westchase-painting", name: "Westchase Painting" },
    { slug: "tampa-ac", name: "Tampa AC" },
  ];
  it("matches a host to a client by slug or name and refuses ambiguity", () => {
    expect(matchClient("www.acmeelectric.example", clients)).toBe("acme-electric");
    expect(matchClient("app.westchasepainting.net", clients)).toBe("westchase-painting");
    expect(matchClient("github.com", clients)).toBeNull();
    expect(matchClient("tampaac.com", clients)).toBe("tampa-ac");
    expect(matchClient("ac.com", clients)).toBeNull();
  });
});

describe("files", () => {
  it.live("lists sorted files by client and kind, and describes their folders", () =>
    Effect.gen(function* () {
      const box = yield* sandbox;
      const files = makeFiles(makeJobs(), keystone([]), box.roots, box.env);
      const all = yield* files.list({});
      expect(all.map((file) => [file.client, file.project, file.kind])).toEqual(
        expect.arrayContaining([
          ["kincaid-electric", "Panel upgrade", "Invoices"],
          [null, null, "Other"],
        ]),
      );
      expect((yield* files.list({ client: "kincaid-electric" })).length).toBe(1);
      expect((yield* files.list({ kind: "Other" })).length).toBe(1);
      expect(
        describePath(
          box.path,
          box.slp,
          box.path.join(box.slp, "Personal", "General", "Invoices", "a.pdf"),
        ),
      ).toEqual({
        client: null,
        project: null,
        kind: "Invoices",
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("reads a sorted CSV and refuses paths outside the roots, including through a link", () =>
    Effect.gen(function* () {
      const box = yield* sandbox;
      const files = makeFiles(makeJobs(), keystone([]), box.roots, box.env);
      const csv = box.path.join(
        box.slp,
        "kincaid-electric",
        "Panel upgrade",
        "Invoices",
        "2026-11-16 invoice-1042.csv",
      );
      const result = yield* files.read(csv);
      expect(result._tag).toBe("Table");
      for (const path of [
        box.path.join(box.secret, "id_rsa"),
        box.path.join(box.downloads, "link", "id_rsa"),
        "/etc/passwd",
        box.path.join(box.slp, "..", "elsewhere", "id_rsa"),
      ]) {
        const error = yield* Effect.flip(files.allow(path));
        expect(error.code).toBe("not-allowed");
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("sends a file to Drive without exposing the upload link", () =>
    Effect.gen(function* () {
      const box = yield* sandbox;
      const calls: Array<[string, unknown]> = [];
      const puts: Array<{ url: string; range: string | null }> = [];
      const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
        puts.push({ url: String(url), range: new Headers(init?.headers).get("content-range") });
        return new Response(JSON.stringify({ id: "drive-file-1" }), { status: 200 });
      }) as typeof fetch;
      const files = makeFiles(makeJobs(), keystone(calls), box.roots, box.env, fetcher);
      const csv = box.path.join(
        box.slp,
        "kincaid-electric",
        "Panel upgrade",
        "Invoices",
        "2026-11-16 invoice-1042.csv",
      );
      const result = yield* files.toDrive({
        path: csv,
        client: "kincaid-electric",
        folderId: "FOLDER1",
      });
      expect(result).toEqual({ driveFileId: "drive-file-1", sizeBytes: 19 });
      expect(JSON.stringify(result)).not.toContain("session-secret");
      expect(calls[0]).toEqual([
        "drive_upload_url",
        expect.objectContaining({ name: "2026-11-16 invoice-1042.csv", folder_id: "FOLDER1" }),
      ]);
      expect(puts[0]?.range).toBe("bytes 0-18/19");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("asks the desktop to save a URL and returns where it landed", () =>
    Effect.gen(function* () {
      const box = yield* sandbox;
      const jobs = makeJobs();
      const files = makeFiles(jobs, keystone([]), box.roots, box.env);
      const desktop = yield* Effect.forkChild(
        Effect.forever(
          Effect.gen(function* () {
            for (const job of yield* jobs.claim(20)) {
              yield* jobs.complete({
                id: job.id,
                ok: true,
                reason: "placed",
                data: {
                  path: box.path.join(
                    box.slp,
                    "kincaid-electric",
                    "General",
                    "Invoices",
                    "2026-11-17 a.pdf",
                  ),
                  client: "kincaid-electric",
                  project: null,
                  kind: "Invoices",
                  reason: "intent",
                  origin: null,
                  placedAt: "2026-11-17T00:00:00.000Z",
                },
              });
            }
          }),
        ),
      );
      const placement = yield* files.save({
        tabId: "tab_1",
        url: "https://x.test/a.pdf",
        client: "kincaid-electric",
        project: null,
        kind: "Invoices",
      });
      yield* Fiber.interrupt(desktop);
      expect(placement).toMatchObject({
        client: "kincaid-electric",
        kind: "Invoices",
        reason: "intent",
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("urlRead", () => {
  it("classifies private addresses", () => {
    for (const address of [
      "127.0.0.1",
      "10.2.3.4",
      "192.168.1.9",
      "172.20.0.1",
      "169.254.169.254",
      "::1",
      "fd00::1",
      "::ffff:10.0.0.1",
    ]) {
      expect(isPrivateAddress(address)).toBe(true);
    }
    expect(isPrivateAddress("93.184.216.34")).toBe(false);
  });

  it("refuses http, private hosts and redirects into private space; reads a public file", async () => {
    await expect(fetchPublicDocument("http://example.test/a.pdf")).rejects.toMatchObject({
      _tag: "UnsafeUrl",
    });
    await expect(
      fetchPublicDocument("https://internal.test/a.csv", {
        resolveHost: async () => ["10.0.0.5"],
        fetcher: (async () => new Response("x")) as typeof fetch,
      }),
    ).rejects.toMatchObject({ _tag: "UnsafeUrl" });
    const hosts: Record<string, string[]> = {
      "good.test": ["93.184.216.34"],
      "bad.test": ["127.0.0.1"],
    };
    const redirecting = (async (url: string | URL) =>
      String(url).includes("good.test")
        ? new Response(null, { status: 302, headers: { location: "https://bad.test/secret.csv" } })
        : new Response("ok")) as typeof fetch;
    await expect(
      fetchPublicDocument("https://good.test/a.csv", {
        resolveHost: async (host) => hosts[host] ?? [],
        fetcher: redirecting,
      }),
    ).rejects.toMatchObject({ _tag: "UnsafeUrl" });
    const document = await fetchPublicDocument("https://good.test/report.csv", {
      resolveHost: async (host) => hosts[host] ?? [],
      fetcher: (async () =>
        new Response("a,b\n1,2\n", { headers: { "content-type": "text/csv" } })) as typeof fetch,
    });
    expect(document.name).toBe("report.csv");
    expect(document.data.toString()).toBe("a,b\n1,2\n");
  });
});
