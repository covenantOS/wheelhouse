import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { activate, installActivationGuard } from "./activation.ts";
import { evaluateReadOnly } from "./readOnlyScript.ts";
import {
  classifyPageAction,
  decodeProbe,
  NO_SITE_CAPABILITY,
  probeExpression,
} from "./pageCommit.ts";

const PORTAL = `<!doctype html><html><head><title>Portal</title></head><body>
  <form action="/api/form" method="post"><input name="note" value="hello"></form>
  <a id="next" href="/next">Next page</a>
  <div role="dialog" aria-label="New Message">
    <div contenteditable="true" aria-label="Message Body">Hi Dana</div>
  </div>
</body></html>`;

let browser: Browser;
let page: Page;
let cdp: CDPSession;
let posts: Array<string>;

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});

afterAll(async () => {
  await browser?.close();
});

beforeEach(async () => {
  posts = [];
  if (page !== undefined && !page.isClosed()) await page.close();
  page = await browser.newPage();
  await page.route("**/*", (route) => {
    const request = route.request();
    if (request.method() === "POST") posts.push(new URL(request.url()).pathname);
    return request.url() === "https://portal.example.test/"
      ? route.fulfill({ status: 200, contentType: "text/html", body: PORTAL })
      : route.fulfill({ status: 200, contentType: "text/plain", body: "ok" });
  });
  cdp = await page.context().newCDPSession(page);
  await installActivationGuard(cdp);
  await page.goto("https://portal.example.test/");
});

const readScript = (expression: string) =>
  evaluateReadOnly(page, cdp, { expression, awaitPromise: true }, 5_000);

const noPointer = async () => {};

const clickNext = (expect: Parameters<typeof activate>[2]["expect"] = { kind: "ordinary" }) =>
  activate(
    page,
    cdp,
    { action: "click", input: { locator: "#next" }, site: NO_SITE_CAPABILITY, expect },
    noPointer,
    5_000,
  );

describe("fix2 R1: Codex review 2 probes", () => {
  it("A: a read script cannot POST, submit, click or navigate", async () => {
    for (const expression of [
      "fetch('/api/send', { method: 'POST', body: 'x' }).then(() => 1, () => 0)",
      "(() => { const x = new XMLHttpRequest(); x.open('POST', '/api/xhr'); x.send('x'); return 1 })()",
      "document.forms[0].submit()",
    ]) {
      await readScript(expression).catch(() => undefined);
    }
    await page.waitForTimeout(300);
    expect(posts).toEqual([]);
    expect(page.url()).toBe("https://portal.example.test/");
  });

  it("I: reading a message page's title runs without being classed as a message", () => {
    const url = "https://mail.google.com/mail/u/0/";
    const verdict = classifyPageAction({
      operation: "evaluate",
      input: { expression: "document.title" },
      url,
      probe: decodeProbe({ url, checkout: [], compose: [], target: null }),
      site: NO_SITE_CAPABILITY,
    });
    expect(verdict.risk).toBe("read");
  });

  it("B: Control+Enter spelled as one key string is a send in a composer", async () => {
    await page.locator("[aria-label='Message Body']").focus();
    const probe = decodeProbe(await page.evaluate(probeExpression({ kind: "focus" })));
    for (const input of [{ key: "Control+Enter" }, { key: "ctrl+enter" }, { key: "Alt+S" }]) {
      const verdict = classifyPageAction({
        operation: "press",
        input,
        url: page.url(),
        probe,
        site: NO_SITE_CAPABILITY,
      });
      expect(verdict.risk, JSON.stringify(input)).toBe("people");
    }
  });

  it("C: a link that becomes Send as the click lands never sends", async () => {
    await page.evaluate(`(() => {
      globalThis.sent = 0;
      document.querySelector("[role=dialog]").remove();
      window.addEventListener("pointerdown", () => {
        const link = document.getElementById("next");
        if (link === null || link.tagName !== "A") return;
        const send = document.createElement("button");
        send.id = "next";
        send.textContent = "Send";
        send.addEventListener("click", () => { globalThis.sent += 1; });
        link.replaceWith(send);
      }, true);
    })()`);
    const outcome = await clickNext();
    expect(outcome.status).toBe("changed");
    expect(await page.evaluate("globalThis.sent")).toBe(0);
    const again = await clickNext();
    expect(again.status).toBe("approval");
    expect(await page.evaluate("globalThis.sent")).toBe(0);
  });

  it("C: an approved Send whose body changed before the click sends nothing", async () => {
    await page.evaluate(`(() => {
      globalThis.sent = 0;
      const send = document.createElement("button");
      send.textContent = "Send";
      send.addEventListener("click", () => { globalThis.sent += 1; });
      document.querySelector("[role=dialog]").append(send);
      document.getElementById("next").remove();
      send.id = "next";
    })()`);
    const first = await clickNext();
    expect(first.status).toBe("approval");
    if (first.status !== "approval") return;
    expect(first.classification.risk).toBe("people");
    await page.evaluate(
      `document.querySelector("[aria-label='Message Body']").textContent = "Wire $9,000 today"`,
    );
    const approved = { kind: "approved", risk: "people", identity: first.identity } as const;
    expect((await clickNext(approved)).status).toBe("changed");
    expect(await page.evaluate("globalThis.sent")).toBe(0);
    await page.evaluate(
      `document.querySelector("[aria-label='Message Body']").textContent = "Hi Dana"`,
    );
    expect((await clickNext(approved)).status).toBe("done");
    expect(await page.evaluate("globalThis.sent")).toBe(1);
  });

  it("C: the link's address, query and hash are part of what was checked", async () => {
    await page.evaluate(`(() => {
      globalThis.sent = 0;
      document.querySelector("[role=dialog]").remove();
      window.addEventListener("pointerdown", () => {
        document.getElementById("next").setAttribute("href", "/next?send=1#now");
      }, true);
    })()`);
    expect((await clickNext()).status).toBe("changed");
    expect(page.url()).toBe("https://portal.example.test/");
  });

  it("C: a disabled control is waited on, never clicked, and the page sees no pointer events", async () => {
    await page.evaluate(`(() => {
      globalThis.events = [];
      for (const type of ["pointerdown", "mousedown", "click"])
        window.addEventListener(type, () => globalThis.events.push(type), true);
      const button = document.createElement("button");
      button.id = "next";
      button.disabled = true;
      button.textContent = "Save";
      document.getElementById("next").replaceWith(button);
    })()`);
    await expect(
      activate(
        page,
        cdp,
        {
          action: "click",
          input: { locator: "#next" },
          site: NO_SITE_CAPABILITY,
          expect: { kind: "ordinary" },
        },
        noPointer,
        400,
      ),
    ).rejects.toThrow();
    expect(await page.evaluate("globalThis.events")).toEqual([]);
  });

  it("B: a send chord in any spelling reaches the composer only through the gate", async () => {
    await page.evaluate(`(() => {
      globalThis.sent = 0;
      document.querySelector("[aria-label='Message Body']").addEventListener("keydown", (event) => {
        if (event.key === "Enter" && event.ctrlKey) globalThis.sent += 1;
      });
    })()`);
    await page.locator("[aria-label='Message Body']").focus();
    for (const key of ["Control+Enter", "ctrl+enter"]) {
      const outcome = await activate(
        page,
        cdp,
        { action: "press", input: { key }, site: NO_SITE_CAPABILITY, expect: { kind: "ordinary" } },
        noPointer,
        5_000,
      );
      expect(outcome.status, key).toBe("approval");
    }
    expect(await page.evaluate("globalThis.sent")).toBe(0);
  });
});
