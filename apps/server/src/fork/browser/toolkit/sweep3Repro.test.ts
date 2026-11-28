import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import * as ServerBrowserPage from "../../../preview/ServerBrowserPage.ts";
import { activate, installActivationGuard, pinnedScript } from "./activation.ts";
import { NO_SITE_CAPABILITY } from "./pageCommit.ts";

const LOG_GESTURE = `window.pageSaw = [];
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"])
    window.addEventListener(type, (event) => { if (event.isTrusted) window.pageSaw.push(type); }, true);`;

const SWAP_ON_POINTERDOWN = `document.getElementById("next").addEventListener("pointerdown", () => {
    const send = document.createElement("button");
    send.id = "next";
    send.textContent = "Send";
    send.style.cssText = "display:block;width:300px;height:200px";
    send.addEventListener("click", () => { window.sent = (window.sent || 0) + 1; });
    document.getElementById("next").replaceWith(send);
  });`;

const SWAP_ON_HOVER = `window.sent = 0;
  document.getElementById("next").addEventListener("mouseover", () => {
    const send = document.createElement("button");
    send.id = "next";
    send.textContent = "Send";
    send.style.cssText = "display:block;width:300px;height:200px";
    send.addEventListener("click", () => { window.sent += 1; });
    document.getElementById("next").replaceWith(send);
  }, { once: true });`;

const pageWith = (headScript: string) => `<!doctype html><html><head><title>Portal</title>
  <script>${headScript}</script></head><body>
  <a id="next" href="#next" style="display:block;width:300px;height:200px">Next page</a>
  <div style="height:1200px"></div></body></html>`;

let browser: Browser;
let page: Page;
let cdp: CDPSession;
let body = "";
let posts: Array<string> = [];
let pages: Record<string, string> = {};

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});

afterAll(async () => {
  await browser?.close();
});

beforeEach(async () => {
  if (page !== undefined && !page.isClosed()) await page.close();
  page = await browser.newPage();
  posts = [];
  pages = {};
  await page.route("**/*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "POST") posts.push(url.pathname);
    const html = pages[`${url.origin}${url.pathname}`];
    return html !== undefined
      ? route.fulfill({ status: 200, contentType: "text/html", body: html })
      : url.pathname === "/"
        ? route.fulfill({ status: 200, contentType: "text/html", body })
        : route.fulfill({ status: 200, contentType: "text/plain", body: "ok" });
  });
  cdp = await page.context().newCDPSession(page);
});

const clickNext = () =>
  activate(
    page,
    cdp,
    {
      action: "click",
      input: { locator: "#next" },
      site: NO_SITE_CAPABILITY,
      expect: { kind: "ordinary" },
    },
    async () => {},
    5_000,
  );

describe("fix3 R1: the guard runs before the page sees a gesture it cancels", () => {
  it("page capture listeners registered before the guard arms see nothing after the guard blocks", async () => {
    body = pageWith(LOG_GESTURE);
    await installActivationGuard(cdp);
    await page.goto("https://portal.example.test/");
    await page.evaluate(SWAP_ON_POINTERDOWN);
    expect((await clickNext()).status).toBe("changed");
    const saw = (await page.evaluate("window.pageSaw")) as Array<string>;
    expect(saw.filter((type) => type !== "pointerdown")).toEqual([]);
    expect(await page.evaluate("window.sent || 0")).toBe(0);
  });

  it("page capture listeners registered after the guard arms see nothing after the guard blocks", async () => {
    body = pageWith("");
    await installActivationGuard(cdp);
    await page.goto("https://portal.example.test/");
    await page.evaluate(`${LOG_GESTURE}\n${SWAP_ON_POINTERDOWN}`);
    expect((await clickNext()).status).toBe("changed");
    const saw = (await page.evaluate("window.pageSaw")) as Array<string>;
    expect(saw.filter((type) => type !== "pointerdown")).toEqual([]);
    expect(await page.evaluate("window.sent || 0")).toBe(0);
  });

  it("on a page loaded before the guard existed, a control that changes on hover never gets a press, and the page needs a reload", async () => {
    body = pageWith(
      `${LOG_GESTURE}\naddEventListener("DOMContentLoaded", () => { ${SWAP_ON_HOVER} });`,
    );
    await page.goto("https://portal.example.test/");
    await installActivationGuard(cdp);
    const outcome = await clickNext();
    expect(outcome).toMatchObject({ status: "changed", code: "late-guard" });
    expect(await page.evaluate("window.pageSaw")).toEqual([]);
    expect(await page.evaluate("window.sent")).toBe(0);
  });
});

const CHAT_FRAME = `<!doctype html><html><body>
  <input id="msg" value="hello">
  <button id="send" style="width:120px;height:40px">Send</button>
  <script>
    const send = () => fetch("/api/chat-send", { method: "POST", body: "x" });
    document.getElementById("msg").addEventListener("keydown", (event) => { if (event.key === "Enter") send(); });
    document.getElementById("send").addEventListener("click", send);
  </script></body></html>`;

const framePage = (src: string) => `<!doctype html><html><head><title>Mail</title></head><body>
  <iframe id="chat" src="${src}" style="position:absolute;left:20px;top:20px;width:400px;height:200px;border:0"></iframe>
  </body></html>`;

const run = (action: "click" | "press", input: Record<string, unknown>) =>
  activate(
    page,
    cdp,
    { action, input, site: NO_SITE_CAPABILITY, expect: { kind: "ordinary" } },
    async () => {},
    5_000,
  );

const pointOf = async (box: { x: number; y: number; width: number; height: number } | null) => ({
  x: box!.x + box!.width / 2,
  y: box!.y + box!.height / 2,
});

describe("fix3 R1 (review 3 finding 4): frames and closed shadow roots", () => {
  it("Enter in a chat frame on a message site asks before it sends", async () => {
    pages["https://mail.google.com/mail/"] = framePage("/chat");
    pages["https://mail.google.com/chat"] = CHAT_FRAME;
    await installActivationGuard(cdp);
    await page.goto("https://mail.google.com/mail/");
    await page.frameLocator("#chat").locator("#msg").focus();
    expect((await run("press", { key: "Enter" })).status).toBe("approval");
    await page.waitForTimeout(100);
    expect(posts).toEqual([]);
  });

  it("a coordinate click on a same-origin frame's Send asks before it sends", async () => {
    pages["https://mail.google.com/mail/"] = framePage("/chat");
    pages["https://mail.google.com/chat"] = CHAT_FRAME;
    await installActivationGuard(cdp);
    await page.goto("https://mail.google.com/mail/");
    const point = await pointOf(await page.frameLocator("#chat").locator("#send").boundingBox());
    expect((await run("click", point)).status).toBe("approval");
    await page.waitForTimeout(100);
    expect(posts).toEqual([]);
  });

  it("a click on Send inside a cross-origin frame on an ordinary page asks", async () => {
    pages["https://docs.example.test/"] = framePage("https://widget.example.net/chat");
    pages["https://widget.example.net/chat"] = CHAT_FRAME;
    await installActivationGuard(cdp);
    await page.goto("https://docs.example.test/");
    const point = await pointOf(await page.frameLocator("#chat").locator("#send").boundingBox());
    expect((await run("click", point)).status).toBe("approval");
    await page.waitForTimeout(100);
    expect(posts).toEqual([]);
  });

  it("a Send button inside a closed shadow root asks", async () => {
    pages["https://docs.example.test/"] = `<!doctype html><html><body>
      <x-send style="display:block;width:200px;height:60px"></x-send>
      <script>
        const root = document.querySelector("x-send").attachShadow({ mode: "closed" });
        root.innerHTML = '<button style="width:200px;height:60px">Send</button>';
        root.querySelector("button").addEventListener("click", () => fetch("/api/shadow-send", { method: "POST" }));
      </script></body></html>`;
    await installActivationGuard(cdp);
    await page.goto("https://docs.example.test/");
    expect((await run("click", { locator: "x-send" })).status).toBe("approval");
    await page.waitForTimeout(100);
    expect(posts).toEqual([]);
  });
});

describe("fix3 R1 (review 3 finding 9): no fail-open edges in the commit path", () => {
  it("a click that lands after the guard expired reports changed, not done", async () => {
    body = pageWith("");
    await page.goto("https://portal.example.test/");
    const outcome = await activate(
      page,
      cdp,
      {
        action: "click",
        input: { locator: "#next" },
        site: NO_SITE_CAPABILITY,
        expect: { kind: "ordinary" },
      },
      async () => {},
      5_000,
      { armLifetimeMs: 0 },
    );
    expect(outcome.status).toBe("changed");
  });

  it("an approved page script runs only on the document and address it was approved for", async () => {
    body = pageWith("window.ran = 0;");
    await page.goto("https://portal.example.test/");
    const pin = {
      url: page.url(),
      timeOrigin: (await page.evaluate("performance.timeOrigin")) as number,
    };
    const script = pinnedScript("window.ran += 1; window.ran", pin);
    expect(await ServerBrowserPage.evaluate(cdp, { expression: script }, 5_000)).toBe(1);
    await page.evaluate("location.hash = 'elsewhere'");
    await expect(ServerBrowserPage.evaluate(cdp, { expression: script }, 5_000)).rejects.toThrow();
    await page.goto("https://portal.example.test/");
    await page.evaluate("window.ran = 0");
    await expect(ServerBrowserPage.evaluate(cdp, { expression: script }, 5_000)).rejects.toThrow();
    expect(await page.evaluate("window.ran")).toBe(0);
  });
});
