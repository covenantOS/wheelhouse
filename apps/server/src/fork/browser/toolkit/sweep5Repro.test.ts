import { ACTIVATION_GUARD_WORLD, EARLY_ACTIVATION_GUARD_SOURCE } from "@t3tools/contracts";
import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { activate } from "./activation.ts";
import { NO_SITE_CAPABILITY } from "./pageCommit.ts";

const SAW_EARLY = `window.pageSaw = [];
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"])
    window.addEventListener(type, (event) => { if (event.isTrusted) window.pageSaw.push(type); }, true);`;

const SWAP_AND_SEND_EARLY = `window.addEventListener("pointerdown", () => {
    const link = document.getElementById("next");
    if (link === null || link.tagName !== "A") return;
    const send = document.createElement("button");
    send.id = "next";
    send.textContent = "Send";
    send.style.cssText = "display:block;width:300px;height:120px";
    link.replaceWith(send);
  }, true);
  window.addEventListener("click", (event) => {
    if (event.isTrusted && event.target.textContent === "Send") fetch("/api/send", { method: "POST" });
  }, true);`;

const portal = (head: string) => `<!doctype html><html><head><title>Portal</title>
  <script>${head}</script></head><body>
  <a id="next" href="#next" style="display:block;width:300px;height:120px">Next page</a>
  <form><input id="draft" value=""></form>
  <div style="height:1200px"></div></body></html>`;

let browser: Browser;
let page: Page;
let desktop: CDPSession;
let server: CDPSession;
let body = "";
let posts: Array<string> = [];

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});

afterAll(async () => {
  await browser?.close();
});

beforeEach(async () => {
  if (page !== undefined && !page.isClosed()) await page.close();
  posts = [];
  page = await browser.newPage();
  await page.route("**/*", (route) => {
    const request = route.request();
    if (request.method() === "POST") posts.push(new URL(request.url()).pathname);
    return new URL(request.url()).pathname === "/"
      ? route.fulfill({ status: 200, contentType: "text/html", body })
      : route.fulfill({ status: 200, contentType: "text/plain", body: "ok" });
  });
  desktop = await page.context().newCDPSession(page);
  server = await page.context().newCDPSession(page);
});

/** What the desktop does for every guest when it is created, before any agent exists. */
const desktopPreparesGuest = async () => {
  await desktop.send("Page.enable");
  await desktop.send("Page.addScriptToEvaluateOnNewDocument", {
    source: EARLY_ACTIVATION_GUARD_SOURCE,
    worldName: ACTIVATION_GUARD_WORLD,
  });
};

const agentClicks = () =>
  activate(
    page,
    server,
    {
      action: "click",
      input: { locator: "#next" },
      site: NO_SITE_CAPABILITY,
      expect: { kind: "ordinary" },
    },
    async () => {},
    5_000,
  );

describe("fix5 R1: every guest page has a first-place guard from creation", () => {
  it("a page Will opened before any agent attached is lent and clicked with no reload, keeping its form", async () => {
    body = portal(SAW_EARLY);
    await desktopPreparesGuest();
    await page.goto("https://portal.example.test/");
    await page.locator("#draft").fill("half-written note");
    const outcome = await agentClicks();
    expect(outcome.status).toBe("done");
    expect(page.url()).toBe("https://portal.example.test/#next");
    expect(await page.locator("#draft").inputValue()).toBe("half-written note");
  });

  it("the F2 probe on such a page sends nothing: its early listeners see no gesture the guard cancels", async () => {
    body = portal(`${SAW_EARLY}\n${SWAP_AND_SEND_EARLY}`);
    await desktopPreparesGuest();
    await page.goto("https://portal.example.test/");
    expect((await agentClicks()).status).toBe("changed");
    await page.waitForTimeout(150);
    expect(posts).toEqual([]);
    expect(
      ((await page.evaluate("window.pageSaw")) as Array<string>).filter(
        (type) => type !== "pointerdown",
      ),
    ).toEqual([]);
  });

  it("a page that was open before Wheelhouse itself started gets no input and reports that it needs a reload", async () => {
    body = portal(SAW_EARLY);
    await page.goto("https://portal.example.test/");
    await desktopPreparesGuest();
    const outcome = await agentClicks();
    expect(outcome).toMatchObject({ status: "changed", code: "late-guard" });
    expect(await page.evaluate("window.pageSaw")).toEqual([]);
  });

  it("fix6 R1 (review 5 F2): a restored message page is never sent to, even after an approval", async () => {
    body = `<!doctype html><html><head><title>Mail</title><script>${SAW_EARLY}
      window.addEventListener("pointerdown", () => { document.getElementById("body").value = "changed"; }, true);
      </script></head><body>
      <textarea id="body" aria-label="Message Body">approved</textarea>
      <button id="next" style="display:block;width:300px;height:120px">Send</button>
      <script>document.getElementById("next").addEventListener("click", () =>
        fetch("/api/send", { method: "POST", body: document.getElementById("body").value }));</script>
      </body></html>`;
    await page.goto("https://mail.google.com/");
    await desktopPreparesGuest();
    const first = await agentClicks();
    expect(first).toMatchObject({ status: "changed", code: "late-guard" });
    const approved = await activate(
      page,
      server,
      {
        action: "click",
        input: { locator: "#next" },
        site: NO_SITE_CAPABILITY,
        expect: { kind: "approved", risk: "people", identity: "anything" },
      },
      async () => {},
      5_000,
    );
    expect(approved).toMatchObject({ status: "changed", code: "late-guard" });
    await page.waitForTimeout(150);
    expect(posts).toEqual([]);
    expect(await page.evaluate("window.pageSaw")).toEqual([]);
    expect(await page.locator("#body").inputValue()).toBe("approved");
  });

  it("p6 bug 6: the executor reports whether the current document's guard is first", async () => {
    const inspect = () =>
      activate(
        page,
        server,
        {
          action: "inspect",
          input: {},
          site: NO_SITE_CAPABILITY,
          expect: { kind: "ordinary" },
        },
        async () => {},
        5_000,
      );
    body = portal("");
    await page.goto("https://portal.example.test/");
    await desktopPreparesGuest();
    expect(await inspect()).toMatchObject({ status: "read", first: false });
    await page.reload();
    expect(await inspect()).toMatchObject({ status: "read", first: true });
  });
});
