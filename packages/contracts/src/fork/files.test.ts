import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

const roundTrip = <S extends Schema.ConstraintCodec<unknown, unknown>>(
  schema: S,
  value: unknown,
) => {
  const decoded = Schema.decodeUnknownSync(schema)(value);
  expect(Schema.encodeSync(schema)(decoded)).toEqual(value);
  return decoded;
};

const rejects = (schema: Schema.ConstraintDecoder<unknown>, value: unknown) =>
  expect(() => Schema.decodeUnknownSync(schema)(value)).toThrow();
import { ClientSlug } from "./agentIds.ts";
import {
  DownloadPlacement,
  DownloadRule,
  FILES_AREA,
  FilesSaveInput,
  fileKindFromName,
  ReadResult,
} from "./files.ts";

describe("files", () => {
  it("round-trips placements, rules and read results", () => {
    roundTrip(DownloadPlacement, {
      path: "C:\\Users\\user\\Wheelhouse Files\\kincaid-electric\\General\\Invoices\\2026-11-17 invoice-1042.pdf",
      client: "kincaid-electric",
      project: null,
      kind: "Invoices",
      reason: "origin-client",
      origin: "https://app.towbook.com",
      placedAt: "2026-11-17T12:00:00.000Z",
    });
    roundTrip(DownloadRule, {
      id: "rule-1",
      origin: "https://app.towbook.com",
      namePattern: "invoice-*",
      mime: null,
      client: "kincaid-electric",
      project: "Billing",
      kind: "Invoices",
      createdAt: "2026-11-17T12:00:00.000Z",
    });
    roundTrip(ReadResult, {
      _tag: "Transcript",
      words: [{ text: "hello", startMs: 0, endMs: 300 }],
      engine: "lewis-faster-whisper",
    });
  });

  it("sorts by name and MIME and rejects unsafe folder names", () => {
    expect(fileKindFromName("Invoice-1042.pdf", "application/pdf")).toBe("Invoices");
    expect(fileKindFromName("leads.csv", "text/csv")).toBe("Exports");
    expect(fileKindFromName("photo.HEIC", null)).toBe("Images");
    expect(fileKindFromName("setup.msi", null)).toBe("Installers");
    expect(fileKindFromName("notes.txt", "text/plain")).toBe("Other");
    rejects(DownloadRule, {
      id: "rule-2",
      origin: null,
      namePattern: null,
      mime: null,
      client: null,
      project: "..\\Windows",
      kind: "Other",
      createdAt: "2026-11-17T12:00:00.000Z",
    });
  });

  it("accepts a save with a tab and exposes the client list and reveal calls", () => {
    roundTrip(FilesSaveInput, {
      url: "https://app.towbook.com/export.csv",
      intent: { client: "kincaid-electric", project: null, kind: "Exports" },
      tabId: "tab-1",
    });
    roundTrip(FilesSaveInput, {
      url: "https://app.towbook.com/export.csv",
      intent: { client: null, project: null, kind: null },
    });
    expect(FILES_AREA.methods.clients).toBeDefined();
    expect(FILES_AREA.methods.reveal).toBeDefined();
    roundTrip(Schema.Array(Schema.Struct({ slug: ClientSlug, name: Schema.String })), [
      { slug: "kincaid-electric", name: "Kincaid Electric" },
    ]);
  });
});
