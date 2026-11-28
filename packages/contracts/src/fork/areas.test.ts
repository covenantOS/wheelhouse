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
import { AreaEventMessage, AreaInvokeRequest, WHEELHOUSE_AREAS } from "./areas.ts";
import { APPROVALS_AREA } from "./approvals.ts";
import { FILES_AREA } from "./files.ts";
import { HUMAN_AREA } from "./human.ts";
import { SECRETS_AREA } from "./secrets.ts";

describe("areas", () => {
  it("round-trips invoke requests and events", () => {
    roundTrip(AreaInvokeRequest, { area: "files", method: "list", input: null });
    roundTrip(AreaEventMessage, { area: "approvals", event: "requested", payload: { id: "x" } });
  });

  it("rejects unknown areas and bad member names", () => {
    rejects(AreaInvokeRequest, { area: "nope", method: "list", input: null });
    rejects(AreaInvokeRequest, { area: "files", method: "Bad Name", input: null });
  });

  it("lists the kept areas that open databases for local persistence", () => {
    for (const name of ["prefs", "forms", "files", "approvals"]) {
      expect(WHEELHOUSE_AREAS).toContain(name);
      roundTrip(AreaInvokeRequest, { area: name, method: "list", input: null });
    }
  });

  it("every declared area spec names a known area", () => {
    for (const spec of [APPROVALS_AREA, SECRETS_AREA, FILES_AREA, HUMAN_AREA]) {
      expect(WHEELHOUSE_AREAS).toContain(spec.area);
    }
  });
});
