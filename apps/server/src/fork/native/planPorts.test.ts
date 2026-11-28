import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { Files } from "../files/FilesService.ts";
import { PlanPortsService } from "./plan.ts";
import { layerPlanPorts } from "./planPorts.ts";

const fakes = Layer.succeed(Files, {
  read: (path: string) => Effect.succeed({ _tag: "Text", text: `read ${path}`, pages: 1 }),
} as never);

const caller = { readOnly: true } as never;

it.effect("cross-app file reads succeed while Keystone plan steps await Stage 1B", () =>
  Effect.gen(function* () {
    const ports = yield* PlanPortsService;
    const keystoneExit = yield* ports.keystone!({
      caller,
      step: {
        id: "mail",
        title: "Find the invoice email",
        target: { _tag: "Keystone", tool: "gmail_read", client: null },
        operation: "keystone.gmail_read",
        args: { query: "invoice" },
      } as never,
    }).pipe(Effect.exit);
    expect(keystoneExit._tag).toBe("Failure");
    const read = yield* ports.read!({
      caller,
      step: {
        id: "pdf",
        title: "Read the invoice",
        target: { _tag: "File", path: "C:/Invoices/acme.pdf" },
        operation: "file.read",
        args: {},
      } as never,
    });
    expect(read).toEqual({ _tag: "Text", text: "read C:/Invoices/acme.pdf", pages: 1 });
  }).pipe(Effect.provide(layerPlanPorts.pipe(Layer.provide(fakes)))),
);
