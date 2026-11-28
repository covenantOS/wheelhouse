import * as NodeURL from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { claimServerCdpDomain, type ServerCdpSession } from "../cdpTaps.ts";
import type { CapturedSample } from "./samples.ts";
import { makeNetTap } from "./serverTap.ts";

const flush = async () => {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
};

const fakeSession = (origin: string) => {
  const sent: string[] = [];
  const listeners = new Map<string, Array<(params: unknown) => void>>();
  const session: ServerCdpSession = {
    send: async (method, params) => {
      sent.push(method);
      if (method === "Runtime.evaluate" && String(params?.["expression"]) === "location.origin")
        return { result: { value: origin } };
      if (method === "Network.getResponseBody")
        return { body: JSON.stringify({ token: "t-secret", status: "won" }) };
      return {};
    },
    on: (event, listener) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    },
    off: () => undefined,
  };
  const emit = (event: string, params: unknown) => {
    for (const listener of listeners.get(event) ?? []) listener(params);
  };
  return { session, sent, emit };
};

describe("server Network claims", () => {
  it("drops a claim whose enable failed, retries on the next and counts same-owner claims apart", async () => {
    const sent: string[] = [];
    let failNext = true;
    const session: ServerCdpSession = {
      send: async (method) => {
        sent.push(method);
        if (method === "Network.enable" && failNext) {
          failNext = false;
          throw new Error("Target closed");
        }
        return {};
      },
      on: () => undefined,
      off: () => undefined,
    };
    const failed = claimServerCdpDomain(session, "Network", "siteTools.netTap");
    expect(await failed.ready).toBe(false);
    const first = claimServerCdpDomain(session, "Network", "siteTools.netTap");
    const second = claimServerCdpDomain(session, "Network", "siteTools.netTap");
    expect(await first.ready).toBe(true);
    failed.release();
    first.release();
    expect(sent).toEqual(["Network.enable", "Network.enable"]);
    second.release();
    await flush();
    expect(sent).toEqual(["Network.enable", "Network.enable", "Network.disable"]);
  });
});

describe("server network tap", () => {
  it("enables Network while capture is on, disables it when capture turns off", async () => {
    let on = true;
    const batches: CapturedSample[][] = [];
    const tap = makeNetTap({
      enabled: () => Effect.succeed(on),
      probeSource: "function(p) { return []; }",
      watches: () => [],
      onBatch: (_tab, _origin, samples) => batches.push([...samples]),
    });
    const { session, sent, emit } = fakeSession("https://app.example.com");
    tap.attached({ threadId: "t", tabId: "tab_1" }, session);
    await flush();
    expect(sent).toContain("Network.enable");
    emit("Network.requestWillBeSent", {
      requestId: "r1",
      type: "Fetch",
      request: { method: "GET", url: "https://app.example.com/v1/items?q=secret", headers: {} },
    });
    emit("Network.responseReceived", {
      requestId: "r1",
      response: { status: 200, mimeType: "application/json" },
    });
    emit("Network.loadingFinished", { requestId: "r1" });
    await flush();
    await flush();
    expect(batches).toHaveLength(1);
    expect(JSON.stringify(batches)).not.toContain("secret");
    expect(batches[0]![0]!.url).toMatch(
      /^https:\/\/app\.example\.com\/\{w-[0-9a-f]{8}\}\/\{w-[0-9a-f]{8}\}\?\{k-[0-9a-f]{8}\}=$/,
    );
    on = false;
    tap.recheck();
    await flush();
    await flush();
    expect(sent).toContain("Network.disable");
  });

  it("keeps Network on while another server tap still claims it", async () => {
    const other = makeNetTap({
      enabled: () => Effect.succeed(true),
      probeSource: "function(p) { return []; }",
      watches: () => [],
      onBatch: () => undefined,
    });
    let on = true;
    const tap = makeNetTap({
      enabled: () => Effect.succeed(on),
      probeSource: "function(p) { return []; }",
      watches: () => [],
      onBatch: () => undefined,
    });
    const { session, sent } = fakeSession("https://app.example.com");
    tap.attached({ threadId: "t", tabId: "tab_1" }, session);
    other.attached({ threadId: "t", tabId: "tab_1" }, session);
    await flush();
    await flush();
    on = false;
    tap.recheck();
    await flush();
    await flush();
    expect(sent.filter((method) => method === "Network.enable")).toEqual(["Network.enable"]);
    expect(sent).not.toContain("Network.disable");
  });

  it("reports exchanges it had to drop", async () => {
    const drops: number[] = [];
    const tap = makeNetTap({
      enabled: () => Effect.succeed(true),
      probeSource: "function(p) { return []; }",
      watches: () => [],
      onBatch: (_tab, origin, samples, dropped) => {
        if (samples.length === 0) drops.push(dropped);
        expect(origin).toBe("https://app.example.com");
      },
      maxPending: 2,
    });
    const { session, emit } = fakeSession("https://app.example.com");
    tap.attached({ threadId: "t", tabId: "tab_1" }, session);
    await flush();
    await flush();
    for (const id of ["a", "b", "c", "d"])
      emit("Network.requestWillBeSent", {
        requestId: id,
        type: "Fetch",
        request: { method: "GET", url: `https://app.example.com/v1/items/${id}1`, headers: {} },
      });
    expect(drops.reduce((sum, count) => sum + count, 0)).toBe(2);
  });

  it("starts capture when a later recheck turns it on", async () => {
    let on = false;
    const tap = makeNetTap({
      enabled: () => Effect.succeed(on),
      probeSource: "function(p) { return []; }",
      watches: () => [],
      onBatch: () => undefined,
    });
    const { session, sent } = fakeSession("https://app.example.com");
    tap.attached({ threadId: "t", tabId: "tab_1" }, session);
    await flush();
    expect(sent).not.toContain("Network.enable");
    on = true;
    tap.recheck();
    await flush();
    await flush();
    expect(sent).toContain("Network.enable");
  });

  it.effect("shares one tap core with the desktop, byte for byte", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const server = yield* fs.readFileString(
        NodeURL.fileURLToPath(new URL("./tapCore.ts", import.meta.url)),
      );
      const desktop = yield* fs.readFileString(
        NodeURL.fileURLToPath(
          new URL("../../../../desktop/src/fork/netTap/tapCore.ts", import.meta.url),
        ),
      );
      expect(server).toBe(desktop);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
