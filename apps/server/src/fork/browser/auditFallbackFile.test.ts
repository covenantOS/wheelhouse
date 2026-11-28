import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  AuditFallback,
  crc32,
  type FallbackLine,
  frameRecord,
  makeFile,
  parseFallback,
  windowsAclArguments,
} from "./agents/AuditFallback.ts";
import { auditDraftOf } from "./agents/auditFields.ts";

const line = (key: string): FallbackLine => ({
  _tag: "Audit",
  key,
  draft: auditDraftOf({ key, at: 0, operation: "stop", result: "ok", fields: {} }),
});

const openAt = (directory: string, options?: Parameters<typeof makeFile>[1]) =>
  makeFile(directory, options).pipe(Effect.map((fallback) => AuditFallback.of(fallback)));

const posixOnly = it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32");

describe("the audit fallback file", () => {
  it("frames each record with a length and a checksum", () => {
    const framed = frameRecord(line("k1"));
    expect(framed).toMatch(/^[0-9a-f]{8} [0-9a-f]{8} \{.*\}\n$/);
    expect(parseFallback(`\n${framed}`)).toEqual({ lines: [line("k1")], corrupt: 0 });
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });

  it("counts a torn record, a flipped byte and an unframed line, and keeps every good record", () => {
    const good = frameRecord(line("good"));
    const flipped = frameRecord(line("flipped")).replace("flipped", "flippeX");
    const torn = frameRecord(line("torn")).slice(0, 40);
    const parsed = parseFallback(`\n${good}${flipped}\n${torn}\n{"_tag":"Audit"}\n${good}`);
    expect(parsed.lines.map((entry) => entry.key)).toEqual(["good", "good"]);
    expect(parsed.corrupt).toBe(3);
  });

  posixOnly("creates the directory 0700 and the file 0600", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "slp-fallback-perm-" });
      const directory = path.join(root, "fallback");
      const fallback = yield* openAt(directory);
      yield* fallback.append([line("a")]);
      expect((yield* fs.stat(directory)).mode & 0o777).toBe(0o700);
      expect((yield* fs.stat(path.join(directory, "current.jsonl"))).mode & 0o777).toBe(0o600);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  posixOnly("tightens a directory and a file that already exist with wider modes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "slp-fallback-wide-" });
      const directory = path.join(root, "fallback");
      yield* fs.makeDirectory(directory, { mode: 0o755 });
      yield* fs.chmod(directory, 0o755);
      const file = path.join(directory, "current.jsonl");
      yield* fs.writeFileString(file, "", { mode: 0o644 });
      yield* fs.chmod(file, 0o644);
      const fallback = yield* openAt(directory);
      yield* fallback.append([line("a")]);
      expect((yield* fs.stat(directory)).mode & 0o777).toBe(0o700);
      expect((yield* fs.stat(file)).mode & 0o777).toBe(0o600);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  posixOnly(
    "refuses a symlinked directory and a symlinked file, and writes nothing through them",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "slp-fallback-link-" });
        const elsewhere = path.join(root, "elsewhere");
        yield* fs.makeDirectory(elsewhere);
        const linkedDirectory = path.join(root, "linked-directory");
        yield* fs.symlink(elsewhere, linkedDirectory);
        const throughDirectory = yield* openAt(linkedDirectory);
        expect(Exit.isFailure(yield* Effect.exit(throughDirectory.append([line("a")])))).toBe(true);
        expect(yield* fs.readDirectory(elsewhere)).toEqual([]);

        const directory = path.join(root, "real");
        const decoy = path.join(root, "decoy.jsonl");
        yield* fs.writeFileString(decoy, "");
        yield* fs.makeDirectory(directory, { mode: 0o700 });
        yield* fs.symlink(decoy, path.join(directory, "current.jsonl"));
        const throughFile = yield* openAt(directory);
        expect(Exit.isFailure(yield* Effect.exit(throughFile.append([line("a")])))).toBe(true);
        expect(yield* fs.readFileString(decoy)).toBe("");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("starts an append on a fresh record after a torn one and reports the torn record", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "slp-fallback-torn-" });
      const directory = path.join(root, "fallback");
      const fallback = yield* openAt(directory);
      yield* fallback.append([line("before")]);
      yield* fs.writeFileString(
        path.join(directory, "current.jsonl"),
        frameRecord(line("torn")).slice(0, 30),
        { flag: "a" },
      );
      yield* fallback.append([line("after")]);
      const [batch] = yield* fallback.takeBatches;
      expect(batch!.lines.map((entry) => entry.key)).toEqual(["before", "after"]);
      expect(batch!.corrupt).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("moves a batch with a corrupt record aside instead of deleting it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "slp-fallback-corrupt-" });
      const directory = path.join(root, "fallback");
      const fallback = yield* openAt(directory);
      yield* fallback.append([line("a"), line("b")]);
      const current = path.join(directory, "current.jsonl");
      yield* fs.writeFileString(current, (yield* fs.readFileString(current)).replace('"a"', '"z"'));
      const [batch] = yield* fallback.takeBatches;
      expect(batch!.lines.map((entry) => entry.key)).toEqual(["b"]);
      expect(batch!.corrupt).toBe(1);
      yield* fallback.discard(batch!.id);
      expect(yield* fs.readDirectory(directory)).toEqual([`corrupt-${batch!.id}`]);
      expect(yield* fallback.takeBatches).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  posixOnly("syncs the directory after the file is created and after a rotation", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "slp-fallback-sync-" });
      const directory = path.join(root, "fallback");
      const NodeFS = process.getBuiltinModule("node:fs");
      const opened: string[] = [];
      const original = NodeFS.promises.open.bind(NodeFS.promises);
      const spy = vi.spyOn(NodeFS.promises, "open").mockImplementation(((
        target: Parameters<typeof NodeFS.promises.open>[0],
        ...rest: unknown[]
      ) => {
        if (String(target) === directory || String(target) === root) opened.push(String(target));
        return (original as (...args: unknown[]) => Promise<Awaited<ReturnType<typeof original>>>)(
          target,
          ...rest,
        );
      }) as typeof NodeFS.promises.open);
      yield* Effect.addFinalizer(() => Effect.sync(() => spy.mockRestore()));
      const fallback = yield* openAt(directory);
      expect(opened).toContain(root);
      opened.length = 0;
      yield* fallback.append([line("a")]);
      expect(opened).toContain(directory);
      opened.length = 0;
      yield* fallback.takeBatches;
      expect(opened).toContain(directory);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "restricts a Windows directory to the current user and fails closed when it cannot",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "slp-fallback-acl-" });
        const directory = path.join(root, "fallback");
        const restricted: string[] = [];
        const allowed = yield* openAt(directory, {
          platform: "win32",
          restrictWindows: async (target) => {
            restricted.push(target);
          },
        });
        yield* allowed.append([line("a")]);
        expect(restricted).toContain(directory);
        expect(windowsAclArguments("C:\\fallback", "PC\\will")).toEqual([
          "C:\\fallback",
          "/inheritance:r",
          "/grant:r",
          "PC\\will:(OI)(CI)F",
        ]);

        const failing = yield* openAt(path.join(root, "second"), {
          platform: "win32",
          restrictWindows: async () => {
            throw new Error("icacls failed");
          },
        });
        expect(Exit.isFailure(yield* Effect.exit(failing.append([line("b")])))).toBe(true);
        expect(yield* fs.exists(path.join(root, "second", "current.jsonl"))).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
