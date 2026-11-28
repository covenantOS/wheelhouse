// @effect-diagnostics nodeBuiltinImport:off -- The fallback needs lstat, O_NOFOLLOW, fchmod and directory fsync, which FileSystem does not expose.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";

import { AgentGrant } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ServerConfig from "../../../config.ts";
import { AuditDraft } from "./auditDraft.ts";

/**
 * What Stop, Take over and other user actions record when the audit database is slow or
 * failing. Lines are merged into the database later, each at most once (by `key`).
 */
export const FallbackLine = Schema.Union([
  Schema.TaggedStruct("Audit", { key: Schema.String, draft: AuditDraft }),
  Schema.TaggedStruct("Refusals", {
    key: Schema.String,
    draft: AuditDraft,
    count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  }),
  Schema.TaggedStruct("Grant", {
    key: Schema.String,
    grant: AgentGrant,
    revision: Schema.Number,
  }),
]);
export type FallbackLine = typeof FallbackLine.Type;

export interface FallbackBatch {
  readonly id: string;
  readonly lines: ReadonlyArray<FallbackLine>;
  /** Records that failed their length or checksum, or would not decode. They are kept aside, never merged. */
  readonly corrupt: number;
}

export class AuditFallbackError extends Schema.TaggedError<AuditFallbackError>()(
  "AuditFallbackError",
  { cause: Schema.Defect() },
) {}

export class AuditFallback extends Context.Service<
  AuditFallback,
  {
    /** Returns once the lines are on disk (fsync). */
    readonly append: (
      lines: ReadonlyArray<FallbackLine>,
    ) => Effect.Effect<void, AuditFallbackError>;
    /** Sets aside everything appended so far and returns every batch not yet discarded, oldest first. */
    readonly takeBatches: Effect.Effect<ReadonlyArray<FallbackBatch>, AuditFallbackError>;
    /** Removes a merged batch. A batch with corrupt records is moved aside for inspection instead. */
    readonly discard: (batchId: string) => Effect.Effect<void, AuditFallbackError>;
    /** The names of the batches moved aside for corruption; they stay until Will removes them. */
    readonly quarantined: Effect.Effect<ReadonlyArray<string>, AuditFallbackError>;
  }
>()("t3/fork/browser/agents/AuditFallback") {}

const encodeLine = Schema.encodeSync(Schema.fromJsonString(FallbackLine));
const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(FallbackLine));

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1)
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

export const crc32 = (bytes: Uint8Array): number => {
  let value = 0xffffffff;
  for (const byte of bytes) value = CRC_TABLE[(value ^ byte) & 0xff]! ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
};

const hex8 = (value: number) => value.toString(16).padStart(8, "0");

/**
 * One record per line: `<byte length> <crc32> <json>`, both in 8 hex digits. A torn write, a
 * flipped byte or a hand edit fails the length or the checksum and is counted, never skipped.
 */
export const frameRecord = (line: FallbackLine): string => {
  const json = encodeLine(line);
  const bytes = new TextEncoder().encode(json);
  return `${hex8(bytes.length)} ${hex8(crc32(bytes))} ${json}\n`;
};

const RECORD_PATTERN = /^([0-9a-f]{8}) ([0-9a-f]{8}) (.*)$/s;

export interface ParsedFallback {
  readonly lines: ReadonlyArray<FallbackLine>;
  readonly corrupt: number;
}

/**
 * Every record that checks out is kept, in order. Blank lines are the boundaries each append
 * starts with; anything else that does not check out, including a torn last record, is counted.
 */
export const parseFallback = (text: string): ParsedFallback => {
  const lines: FallbackLine[] = [];
  let corrupt = 0;
  for (const raw of text.split("\n")) {
    if (raw.trim() === "") continue;
    const match = RECORD_PATTERN.exec(raw);
    if (match === null) {
      corrupt += 1;
      continue;
    }
    const bytes = new TextEncoder().encode(match[3]!);
    if (hex8(bytes.length) !== match[1] || hex8(crc32(bytes)) !== match[2]) {
      corrupt += 1;
      continue;
    }
    const decoded = decodeLine(match[3]!);
    if (decoded._tag === "Some") lines.push(decoded.value);
    else corrupt += 1;
  }
  return { lines, corrupt };
};

const CURRENT_FILE = "current.jsonl";
const BATCH_PREFIX = "batch-";
const CORRUPT_PREFIX = "corrupt-";
const DIRECTORY_MODE = 0o700;
const FILE_MODE = 0o600;
const GROUP_AND_OTHER = 0o077;

export const windowsAclArguments = (target: string, user: string): ReadonlyArray<string> => [
  target,
  "/inheritance:r",
  "/grant:r",
  `${user}:(OI)(CI)F`,
];

/**
 * Windows has no POSIX modes, so the directory gets an explicit ACL: inheritance removed and
 * full control granted to the current user alone (the files inside inherit it). Other
 * accounts, including Users and Administrators, can no longer read or alter the fallback.
 */
const restrictWindowsAcl = (target: string) =>
  new Promise<void>((resolve, reject) => {
    const domain = process.env.USERDOMAIN;
    const name = NodeOS.userInfo().username;
    const user = domain === undefined || domain === "" ? name : `${domain}\\${name}`;
    NodeChildProcess.execFile(
      "icacls",
      [...windowsAclArguments(target, user)],
      { windowsHide: true },
      (error) => (error === null ? resolve() : reject(error)),
    );
  });

export interface FallbackOptions {
  readonly platform?: NodeJS.Platform;
  readonly restrictWindows?: (directory: string) => Promise<void>;
}

const fsyncDirectory = async (directory: string, platform: NodeJS.Platform) => {
  if (platform === "win32") return;
  const handle = await NodeFS.promises.open(directory, NodeFS.constants.O_RDONLY);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
};

const lstatOrNull = async (target: string) => {
  try {
    return await NodeFS.promises.lstat(target);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw cause;
  }
};

const ownedByCurrentUser = (uid: number) =>
  typeof process.getuid !== "function" || uid === process.getuid();

export const makeFile = Effect.fn("AuditFallback.makeFile")(function* (
  directory: string,
  options: FallbackOptions = {},
) {
  const path = yield* Path.Path;
  const lock = yield* Semaphore.make(1);
  const platform = options.platform ?? (yield* HostProcess.Platform);
  const restrictWindows = options.restrictWindows ?? restrictWindowsAcl;
  const current = path.join(directory, CURRENT_FILE);
  let sequence = 0;
  let prepared = false;
  const corruptCounts = new Map<string, number>();

  const attempt = <A>(run: () => Promise<A>) =>
    Effect.tryPromise({ try: run, catch: (cause) => new AuditFallbackError({ cause }) });

  const prepare = async () => {
    const existing = await lstatOrNull(directory);
    if (existing === null) {
      await NodeFS.promises.mkdir(directory, { recursive: true, mode: DIRECTORY_MODE });
      await fsyncDirectory(path.dirname(directory), platform);
    }
    const info = await NodeFS.promises.lstat(directory);
    if (info.isSymbolicLink() || !info.isDirectory())
      throw new Error("The audit fallback location is a symbolic link or not a directory");
    if (platform === "win32") {
      await restrictWindows(directory);
      return;
    }
    if (!ownedByCurrentUser(info.uid))
      throw new Error("The audit fallback directory belongs to another account");
    if ((info.mode & GROUP_AND_OTHER) !== 0) await NodeFS.promises.chmod(directory, DIRECTORY_MODE);
  };

  const ensurePrepared = Effect.suspend(() =>
    prepared
      ? Effect.void
      : attempt(prepare).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              prepared = true;
            }),
          ),
        ),
  );

  yield* Effect.ignore(lock.withPermit(ensurePrepared));

  const appendBytes = async (bytes: Uint8Array) => {
    const before = await lstatOrNull(current);
    if (before !== null && (before.isSymbolicLink() || !before.isFile()))
      throw new Error("The audit fallback file is a symbolic link or not a regular file");
    const handle = await NodeFS.promises.open(
      current,
      NodeFS.constants.O_WRONLY |
        NodeFS.constants.O_APPEND |
        NodeFS.constants.O_CREAT |
        (NodeFS.constants.O_NOFOLLOW ?? 0),
      FILE_MODE,
    );
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new Error("The audit fallback file is not a regular file");
      if (platform !== "win32") {
        if (!ownedByCurrentUser(info.uid))
          throw new Error("The audit fallback file belongs to another account");
        if ((info.mode & GROUP_AND_OTHER) !== 0) await handle.chmod(FILE_MODE);
      }
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset);
        offset += bytesWritten;
      }
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (before === null) await fsyncDirectory(directory, platform);
  };

  const append: AuditFallback["Service"]["append"] = Effect.fn("AuditFallback.append")(
    function* (lines) {
      if (lines.length === 0) return;
      const bytes = new TextEncoder().encode(`\n${lines.map(frameRecord).join("")}`);
      yield* lock.withPermit(
        ensurePrepared.pipe(Effect.andThen(attempt(() => appendBytes(bytes)))),
      );
    },
  );

  const rotate = lock.withPermit(
    Effect.gen(function* () {
      yield* ensurePrepared;
      const info = yield* attempt(() => lstatOrNull(current));
      if (info === null || info.size === 0) return;
      sequence += 1;
      const stamp = `${yield* Clock.currentTimeMillis}`.padStart(16, "0");
      const name = `${BATCH_PREFIX}${stamp}-${`${sequence}`.padStart(8, "0")}.jsonl`;
      yield* attempt(async () => {
        await NodeFS.promises.rename(current, path.join(directory, name));
        await fsyncDirectory(directory, platform);
      });
    }),
  );

  const readBatch = (name: string) =>
    attempt(async (): Promise<FallbackBatch> => {
      const file = path.join(directory, name);
      const info = await NodeFS.promises.lstat(file);
      if (info.isSymbolicLink() || !info.isFile()) {
        corruptCounts.set(name, 1);
        return { id: name, lines: [], corrupt: 1 };
      }
      const parsed = parseFallback(await NodeFS.promises.readFile(file, "utf8"));
      corruptCounts.set(name, parsed.corrupt);
      return { id: name, lines: parsed.lines, corrupt: parsed.corrupt };
    });

  const takeBatches = Effect.gen(function* () {
    yield* rotate;
    const names = (yield* attempt(() => NodeFS.promises.readdir(directory)))
      .filter((name) => name.startsWith(BATCH_PREFIX) && name.endsWith(".jsonl"))
      .toSorted();
    return yield* Effect.forEach(names, readBatch);
  });

  const discard = Effect.fn("AuditFallback.discard")(function* (batchId: string) {
    if (!batchId.startsWith(BATCH_PREFIX) || batchId.includes("/") || batchId.includes("\\"))
      return;
    const source = path.join(directory, batchId);
    const corrupt = corruptCounts.get(batchId) ?? 0;
    corruptCounts.delete(batchId);
    yield* attempt(async () => {
      if (corrupt > 0)
        await NodeFS.promises.rename(source, path.join(directory, `${CORRUPT_PREFIX}${batchId}`));
      else await NodeFS.promises.rm(source, { force: true });
      await fsyncDirectory(directory, platform);
    });
  });

  const quarantined = attempt(async () =>
    (await NodeFS.promises.readdir(directory))
      .filter((name) => name.startsWith(CORRUPT_PREFIX))
      .toSorted(),
  );

  return AuditFallback.of({ append, takeBatches, discard, quarantined });
});

const FALLBACK_DIRECTORY_NAME = "slp-browser-audit-fallback";

export const layer = Layer.effect(
  AuditFallback,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    return yield* makeFile(path.join(config.stateDir, FALLBACK_DIRECTORY_NAME));
  }),
);

export interface MemoryFallbackState {
  current: FallbackLine[];
  readonly batches: FallbackBatch[];
  sequence: number;
}

export const memoryFallbackState = (): MemoryFallbackState => ({
  current: [],
  batches: [],
  sequence: 0,
});

/** Keeps lines in memory; for tests that do not exercise a crash. */
export const makeMemory = (state: MemoryFallbackState = memoryFallbackState()) =>
  AuditFallback.of({
    append: Effect.fn("AuditFallback.memory.append")((lines) =>
      Effect.sync(() => {
        state.current.push(...lines);
      }),
    ),
    takeBatches: Effect.sync(() => {
      if (state.current.length > 0) {
        state.sequence += 1;
        state.batches.push({
          id: `${BATCH_PREFIX}${state.sequence}`,
          lines: state.current,
          corrupt: 0,
        });
        state.current = [];
      }
      return [...state.batches];
    }),
    discard: Effect.fn("AuditFallback.memory.discard")((batchId) =>
      Effect.sync(() => {
        const index = state.batches.findIndex((batch) => batch.id === batchId);
        if (index !== -1) state.batches.splice(index, 1);
      }),
    ),
    quarantined: Effect.succeed([]),
  });

export const layerMemory = Layer.sync(AuditFallback, () => makeMemory());
