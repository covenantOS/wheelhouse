import { describe, expect, it } from "vite-plus/test";

import { makeTabTap, type NetworkWatch, type TapSample } from "./tapCore.ts";

const flush = async () => {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
};

const harness = (
  options: {
    maxPending?: number;
    watches?: NetworkWatch[];
    claim?: "granted" | "refused" | "fails";
  } = {},
) => {
  const sent: string[] = [];
  const samples: TapSample[] = [];
  const claims: string[] = [];
  const overflow: number[] = [];
  const probes: Array<(value: unknown) => void> = [];
  const bodies = new Map<string, string>();
  const tap = makeTabTap({
    send: (method, params) => {
      sent.push(method);
      if (method === "Runtime.evaluate")
        return new Promise((resolve) => probes.push((value) => resolve({ result: { value } })));
      if (method === "Network.getResponseBody")
        return Promise.resolve({ body: bodies.get(String(params?.["requestId"])) ?? "{}" });
      return Promise.resolve({});
    },
    probeSource: () => "function(pairs) { return pairs; }",
    watches: () => options.watches ?? [],
    emit: (sample) => samples.push(sample),
    claimNetwork: () => {
      if (options.claim === "refused") {
        claims.push("refused");
        return null;
      }
      claims.push("claim");
      return {
        release: () => {
          claims.push("release");
        },
        ready: Promise.resolve(options.claim !== "fails"),
      };
    },
    overflow: (dropped) => overflow.push(dropped),
    maxPending: options.maxPending,
  });
  return { tap, sent, samples, probes, bodies, claims, overflow };
};

const requestEvent = (
  requestId: string,
  url = `https://app.example.com/v1/items/${requestId}`,
) => ({
  requestId,
  type: "XHR",
  request: { method: "GET", url, headers: { "X-Api-Key": "k-secret-value" } },
});

const finish = (tap: ReturnType<typeof makeTabTap>, requestId: string) => {
  tap.message("Network.responseReceived", {
    requestId,
    response: { status: 200, mimeType: "application/json" },
  });
  tap.message("Network.loadingFinished", { requestId });
};

describe("tab network tap", () => {
  it("claims Network on capture and releases its claim, clearing state and header values, on capture off", async () => {
    const { tap, sent, claims } = harness();
    tap.setEnabled(true);
    expect(claims).toEqual(["claim"]);
    expect(sent).not.toContain("Network.enable");
    tap.message("Network.requestWillBeSent", requestEvent("r1"));
    expect(tap.inspect().pending).toBe(1);
    expect(tap.inspect().headerValues).toBe(1);
    tap.setEnabled(false);
    expect(claims).toEqual(["claim", "release"]);
    expect(sent).not.toContain("Network.disable");
    expect(tap.inspect()).toMatchObject({ pending: 0, headerValues: 0, enabled: false });
  });

  it("does not start when the Network claim is refused", () => {
    const { tap, claims } = harness({ claim: "refused" });
    tap.setEnabled(true);
    expect(claims).toEqual(["refused"]);
    tap.message("Network.requestWillBeSent", requestEvent("r1"));
    expect(tap.inspect()).toMatchObject({ enabled: false, pending: 0, refused: 1 });
  });

  it("stops and forgets pending exchanges when its Network enable failed", async () => {
    const { tap } = harness({ claim: "fails" });
    tap.setEnabled(true);
    tap.message("Network.requestWillBeSent", requestEvent("r1"));
    await flush();
    expect(tap.inspect()).toMatchObject({
      enabled: false,
      claimed: false,
      pending: 0,
      headerValues: 0,
      failedEnables: 1,
    });
    tap.setEnabled(true);
    expect(tap.inspect().enabled).toBe(true);
  });

  it("caps pending exchanges, dropping the oldest and reporting every drop", () => {
    const { tap, overflow } = harness({ maxPending: 3 });
    tap.setEnabled(true);
    for (const id of ["a", "b", "c", "d", "e"])
      tap.message("Network.requestWillBeSent", requestEvent(id));
    expect(tap.inspect().pending).toBe(3);
    expect(tap.inspect().pendingIds).toEqual(["c", "d", "e"]);
    expect(overflow.reduce((sum, count) => sum + count, 0)).toBe(2);
  });

  it("never marks a sample as a read from page-load traffic", async () => {
    const { tap, samples } = harness();
    tap.setEnabled(true);
    tap.message("Network.requestWillBeSent", {
      requestId: "d1",
      loaderId: "d1",
      type: "Document",
      request: { method: "GET", url: "https://app.example.com/home", headers: {} },
    });
    tap.message("Network.requestWillBeSent", requestEvent("plain"));
    finish(tap, "plain");
    await flush();
    expect(samples).toHaveLength(1);
    expect(Object.keys(samples[0]!)).not.toContain("navRead");
  });

  it("ignores a probe answer that arrives after the exchange finished", async () => {
    const { tap, samples, probes } = harness();
    tap.setEnabled(true);
    tap.message("Network.requestWillBeSent", requestEvent("r1"));
    finish(tap, "r1");
    await flush();
    expect(samples).toHaveLength(1);
    probes[0]!([{ name: "X-Api-Key", source: "localStorage", sourceKey: "apiKey" }]);
    await flush();
    expect(tap.inspect()).toMatchObject({ pending: 0, resolved: 0, headerValues: 0 });
  });

  it("ignores a probe answer and a body that arrive after capture turned off", async () => {
    const { tap, samples, probes } = harness();
    tap.setEnabled(true);
    tap.message("Network.requestWillBeSent", requestEvent("r1"));
    finish(tap, "r1");
    tap.setEnabled(false);
    probes[0]!([{ name: "X-Api-Key", source: "localStorage", sourceKey: "apiKey" }]);
    await flush();
    expect(samples).toEqual([]);
    expect(tap.inspect()).toMatchObject({ pending: 0, resolved: 0, headerValues: 0 });
  });

  it("uses a probe answer that arrives in time, then forgets the header values", async () => {
    const { tap, samples, probes } = harness();
    tap.setEnabled(true);
    tap.message("Network.requestWillBeSent", requestEvent("r1"));
    probes[0]!([{ name: "X-Api-Key", source: "localStorage", sourceKey: "apiKey" }]);
    await flush();
    expect(tap.inspect().headerValues).toBe(0);
    finish(tap, "r1");
    await flush();
    expect(samples[0]!.requestHeaders).toEqual([
      { name: "X-Api-Key", source: "localStorage", sourceKey: "apiKey" },
    ]);
    expect(JSON.stringify(samples)).not.toContain("k-secret-value");
  });

  it("evaluates equals predicates next to the values and sends only the match", async () => {
    const { tap, samples, bodies } = harness({
      watches: [
        { id: "sub_won", pathTemplate: "/v1/items/{itemId}", field: "item.status", equals: "won" },
        {
          id: "sub_lost",
          pathTemplate: "/v1/items/{itemId}",
          field: "item.status",
          equals: "lost",
        },
      ],
    });
    bodies.set("r1", JSON.stringify({ item: { status: "won" } }));
    tap.setEnabled(true);
    tap.message(
      "Network.requestWillBeSent",
      requestEvent("r1", "https://app.example.com/v1/items/i_123"),
    );
    finish(tap, "r1");
    await flush();
    expect(samples[0]!.matched).toEqual(["sub_won"]);
    expect(JSON.stringify(samples[0])).not.toContain('won"}');
    expect(JSON.stringify(samples[0])).not.toContain("status");
  });

  it("ignores WebSocket frames entirely", () => {
    const { tap } = harness();
    tap.setEnabled(true);
    tap.message("Network.webSocketFrameReceived", {
      requestId: "w",
      response: { payloadData: "secret" },
    });
    tap.message("Network.requestWillBeSent", { ...requestEvent("w"), type: "WebSocket" });
    expect(tap.inspect().pending).toBe(0);
  });
});
