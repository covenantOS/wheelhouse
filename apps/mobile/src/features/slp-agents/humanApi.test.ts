import { expect, it } from "vite-plus/test";

import {
  answerFromPhone,
  humanAnswerBody,
  humanRequestInit,
  humanUrl,
  notePhonePresence,
  stopRunFromPhone,
  type HumanAccess,
} from "./humanApi";

const access: HumanAccess = {
  httpBase: "https://wheelhouse.example/api/device-hub",
  query: { wsTicket: "ticket-123" },
  credentials: false,
};

it("builds the human URL beside the device hub and carries the ticket", () => {
  expect(humanUrl(access, "/pending")).toBe(
    "https://wheelhouse.example/api/slp-browser/human/pending?wsTicket=ticket-123",
  );
  expect(humanUrl({ ...access, query: {} }, "/answer")).toBe(
    "https://wheelhouse.example/api/slp-browser/human/answer",
  );
});

it("sends the cookie when the environment has one", () => {
  const init = humanRequestInit({ ...access, credentials: true }, "GET");
  expect(init.credentials).toBe("include");
  expect(init.method).toBe("GET");
  const posted = humanRequestInit(access, "POST", { device: "phone" });
  expect(posted.credentials).toBe("omit");
  expect(posted.body).toBe(JSON.stringify({ device: "phone" }));
});

it("answers on the phone and remembers what Will chose", () => {
  const body = humanAnswerBody({
    askId: "ask-1" as never,
    value: true,
    remember: "site",
  });
  expect(body.answeredOn).toBe("phone");
  expect(body.value).toBe(true);
  expect(body.remember).toBe("site");
  expect(body.batch).toBeNull();
});

it("stops a run by its run id", async () => {
  const calls: Array<{ readonly url: string; readonly body: unknown }> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({
      url: String(url),
      body: init.body === undefined ? null : JSON.parse(String(init.body)),
    });
    return new Response(JSON.stringify({ ok: true, stopped: 1, threads: 1 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  try {
    const outcome = await stopRunFromPhone(access, { runId: "run-9" });
    expect(outcome?.stopped).toBe(1);
    expect(calls[0]?.url).toContain("/api/slp-browser/human/stop");
    expect(calls[0]?.body).toEqual({ runId: "run-9" });
  } finally {
    globalThis.fetch = original;
  }
});

it("answers and marks the phone as present", async () => {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    calls.push(String(url));
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  try {
    expect(await answerFromPhone(access, { askId: "ask-1" as never, value: true })).toBe(true);
    expect(await notePhonePresence(access)).toBe(true);
    expect(calls[0]).toContain("/human/answer");
    expect(calls[1]).toContain("/human/presence");
  } finally {
    globalThis.fetch = original;
  }
});
