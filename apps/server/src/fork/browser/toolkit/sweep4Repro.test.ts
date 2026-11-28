import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { activate, installActivationGuard, type ActivationExpectation } from "./activation.ts";
import { NO_SITE_CAPABILITY } from "./pageCommit.ts";

const SAW_EARLY = `window.pageSaw = [];
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "keydown"])
    window.addEventListener(type, (event) => { if (event.isTrusted) window.pageSaw.push(type); }, true);`;

const portal = (head: string, body: string) => `<!doctype html><html><head><title>Portal</title>
  <script>${head}</script></head><body>${body}<div style="height:1200px"></div></body></html>`;

const LINK = `<a id="next" href="#next" style="display:block;width:300px;height:120px">Next page</a>`;

const CLOSED_SEND = `<x-composer id="composer" style="display:block;width:320px;height:140px"></x-composer>
  <script>
    const root = document.getElementById("composer").attachShadow({ mode: "closed" });
    root.innerHTML = '<input id="body" value="approved"><button id="send" style="display:block;width:300px;height:100px">Send</button>';
    root.getElementById("send").addEventListener("click", () =>
      fetch("/api/send", { method: "POST", body: root.getElementById("body").value }));
    window.closedRoot = root;
  </script>`;

let browser: Browser;
let page: Page;
let cdp: CDPSession;
let pages: Record<string, string> = {};
let posts: Array<string> = [];

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});

afterAll(async () => {
  await browser?.close();
});

beforeEach(async () => {
  if (page !== undefined && !page.isClosed()) await page.close();
  pages = {};
  posts = [];
  page = await browser.newPage();
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "POST") posts.push(`${url.pathname} ${request.postData() ?? ""}`);
    const html = pages[`${url.origin}${url.pathname}`];
    return html === undefined
      ? route.fulfill({ status: 200, contentType: "text/plain", body: "ok" })
      : route.fulfill({ status: 200, contentType: "text/html", body: html });
  });
  cdp = await page.context().newCDPSession(page);
});

const settle = () => page.waitForTimeout(150);

const clickOn = (
  input: Record<string, unknown>,
  expect: ActivationExpectation = { kind: "ordinary" },
  armLifetimeMs?: number,
) =>
  activate(
    page,
    cdp,
    { action: "click", input, site: NO_SITE_CAPABILITY, expect },
    async () => {},
    5_000,
    armLifetimeMs === undefined ? {} : { armLifetimeMs },
  );

describe("fix4 R1 (guarantee 3, review 4 F2): no input to a document the guard is not first in", () => {
  it("an already-open ordinary page gets no input and the agent gets changed", async () => {
    pages["https://portal.example.test/"] = portal(SAW_EARLY, LINK);
    await page.goto("https://portal.example.test/");
    await installActivationGuard(cdp);
    expect((await clickOn({ locator: "#next" })).status).toBe("changed");
    await settle();
    expect(await page.evaluate("window.pageSaw")).toEqual([]);
    expect(page.url()).toBe("https://portal.example.test/");
  });

  it("an already-open message site offers the reload before any approval and sends nothing", async () => {
    pages["https://mail.google.com/mail/"] = portal(
      SAW_EARLY,
      `<button id="next" style="width:300px;height:120px">Archive</button>
       <script>document.getElementById("next").addEventListener("click", () => fetch("/api/archive", { method: "POST" }));</script>`,
    );
    await page.goto("https://mail.google.com/mail/");
    await installActivationGuard(cdp);
    expect(await clickOn({ locator: "#next" })).toMatchObject({
      status: "changed",
      code: "late-guard",
    });
    await settle();
    expect(await page.evaluate("window.pageSaw")).toEqual([]);
    expect(posts).toEqual([]);
  });

  it("a page loaded after setup is guarded first and the click goes through", async () => {
    pages["https://portal.example.test/"] = portal(SAW_EARLY, LINK);
    await installActivationGuard(cdp);
    await page.goto("https://portal.example.test/");
    expect((await clickOn({ locator: "#next" })).status).toBe("done");
    expect(page.url()).toBe("https://portal.example.test/#next");
  });
});

describe("fix4 R1 (guarantee 3, review 4 F3): an expired guard keeps blocking", () => {
  it("input that lands after the guard expired never reaches the page", async () => {
    pages["https://portal.example.test/"] = portal(
      "",
      `${LINK}<script>${SAW_EARLY}
        document.getElementById("next").addEventListener("click", () => fetch("/api/sent", { method: "POST" }));</script>`,
    );
    await installActivationGuard(cdp);
    await page.goto("https://portal.example.test/");
    expect((await clickOn({ locator: "#next" }, { kind: "ordinary" }, 0)).status).toBe("changed");
    await settle();
    expect(await page.evaluate("window.pageSaw")).toEqual([]);
    expect(posts).toEqual([]);
    expect(page.url()).toBe("https://portal.example.test/");
  });
});

describe("fix4 R1 (guarantee 3, review 4 F4): a closed root's contents are bound", () => {
  it("an approved Send in a closed root whose text changed sends nothing", async () => {
    pages["https://docs.example.test/"] = portal("", CLOSED_SEND);
    await installActivationGuard(cdp);
    await page.goto("https://docs.example.test/");
    const first = await clickOn({ locator: "#composer" });
    expect(first.status).toBe("approval");
    if (first.status !== "approval") return;
    const approved = {
      kind: "approved",
      risk: first.classification.risk,
      identity: first.identity,
    } as const;
    await page.evaluate(`window.closedRoot.getElementById("body").value = "unapproved"`);
    expect((await clickOn({ locator: "#composer" }, approved)).status).toBe("changed");
    await settle();
    expect(posts).toEqual([]);
  });

  it("a closed root's text that changes as the click lands sends nothing", async () => {
    pages["https://docs.example.test/"] = portal("", CLOSED_SEND);
    await installActivationGuard(cdp);
    await page.goto("https://docs.example.test/");
    const first = await clickOn({ locator: "#composer" });
    if (first.status !== "approval") throw new Error(first.status);
    await page.evaluate(`window.addEventListener("pointerdown", () => {
      window.closedRoot.getElementById("body").value = "unapproved";
    }, true)`);
    const approved = {
      kind: "approved",
      risk: first.classification.risk,
      identity: first.identity,
    } as const;
    expect((await clickOn({ locator: "#composer" }, approved)).status).toBe("changed");
    await settle();
    expect(posts).toEqual([]);
  });

  it("an approved Send in a closed root with unchanged text sends that text once", async () => {
    pages["https://docs.example.test/"] = portal("", CLOSED_SEND);
    await installActivationGuard(cdp);
    await page.goto("https://docs.example.test/");
    const first = await clickOn({ locator: "#composer" });
    if (first.status !== "approval") throw new Error(first.status);
    const approved = {
      kind: "approved",
      risk: first.classification.risk,
      identity: first.identity,
    } as const;
    expect((await clickOn({ locator: "#composer" }, approved)).status).toBe("done");
    await settle();
    expect(posts).toEqual(["/api/send approved"]);
  });
});
