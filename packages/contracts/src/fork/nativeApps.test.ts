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
import {
  NativeActInput,
  nativeActionNeedsInputMutex,
  NativeActResult,
  NativeSnapshot,
  VisionMarksResult,
} from "./nativeApps.ts";

describe("nativeApps", () => {
  it("round-trips a snapshot, an action and vision marks", () => {
    roundTrip(NativeSnapshot, {
      window: {
        ref: "w-12",
        app: "EXCEL.EXE",
        title: "Book1 - Excel",
        pid: 4120,
        bounds: { x: 0, y: 0, width: 1280, height: 800 },
        elevated: false,
      },
      nodes: [
        {
          ref: "n1",
          parentRef: null,
          role: "window",
          name: "Book1",
          value: null,
          states: [],
          bounds: null,
        },
        {
          ref: "n2",
          parentRef: "n1",
          role: "edit",
          name: "A1",
          value: "",
          states: ["focusable"],
          bounds: null,
        },
      ],
      truncated: false,
    });
    roundTrip(NativeActInput, { window: "w-12", ref: "n2", action: "setValue", value: "42" });
    roundTrip(NativeActResult, {
      _tag: "Refused",
      code: "elevated-app",
      message: "Run Wheelhouse as administrator to drive this app.",
    });
    roundTrip(VisionMarksResult, {
      scope: { _tag: "Window", window: "w-12" },
      capture: 3,
      imagePath: "/tmp/marks.png",
      marks: [{ id: 1, box: { x: 10, y: 10, width: 24, height: 24 }, source: "grid", label: "1" }],
    });
  });

  it("only input actions take the input mutex", () => {
    expect(nativeActionNeedsInputMutex("setValue")).toBe(false);
    expect(nativeActionNeedsInputMutex("press")).toBe(false);
    expect(nativeActionNeedsInputMutex("typeText")).toBe(true);
    expect(nativeActionNeedsInputMutex("click")).toBe(true);
    rejects(NativeActInput, { window: "w-12", ref: "n2", action: "drag", value: null });
  });
});
