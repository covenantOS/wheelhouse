/**
 * A small read-only ZIP reader (central directory, stored and deflated entries) for XLSX and
 * DOCX, so documents open without a native dependency. Entry sizes are capped to refuse zip bombs.
 */
import * as NodeZlib from "node:zlib";

import * as Schema from "effect/Schema";

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;

export interface ZipEntry {
  readonly name: string;
  readonly read: () => Buffer;
}

export class ZipError extends Schema.TaggedError<ZipError>()("ZipError", {
  message: Schema.String,
}) {}

export const readZip = (buffer: Buffer): ReadonlyMap<string, ZipEntry> => {
  let eocd = -1;
  for (let at = buffer.length - 22; at >= Math.max(0, buffer.length - 65_557); at -= 1) {
    if (buffer.readUInt32LE(at) === EOCD_SIGNATURE) {
      eocd = at;
      break;
    }
  }
  if (eocd < 0) throw new ZipError({ message: "Not a zip archive." });
  const count = buffer.readUInt16LE(eocd + 10);
  let at = buffer.readUInt32LE(eocd + 16);
  const entries = new Map<string, ZipEntry>();
  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(at) !== CENTRAL_SIGNATURE)
      throw new ZipError({ message: "Corrupt zip directory." });
    const method = buffer.readUInt16LE(at + 10);
    const compressedSize = buffer.readUInt32LE(at + 20);
    const size = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    const localOffset = buffer.readUInt32LE(at + 42);
    const name = buffer.toString("utf8", at + 46, at + 46 + nameLength);
    entries.set(name, {
      name,
      read: () => {
        if (size > MAX_ENTRY_BYTES) throw new ZipError({ message: "Zip entry is too large." });
        if (buffer.readUInt32LE(localOffset) !== LOCAL_SIGNATURE)
          throw new ZipError({ message: "Corrupt zip entry." });
        const start =
          localOffset +
          30 +
          buffer.readUInt16LE(localOffset + 26) +
          buffer.readUInt16LE(localOffset + 28);
        const raw = buffer.subarray(start, start + compressedSize);
        if (method === 0) return Buffer.from(raw);
        if (method === 8) return NodeZlib.inflateRawSync(raw, { maxOutputLength: MAX_ENTRY_BYTES });
        throw new ZipError({ message: `Unsupported zip method ${method}.` });
      },
    });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
};
