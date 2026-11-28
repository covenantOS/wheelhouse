import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import {
  classifyPageAction,
  decodeProbe,
  NO_SITE_CAPABILITY,
  probeExpression,
  type ProbeTargetSpec,
  type SiteCapability,
} from "./pageCommit.ts";

const GMAIL = `<!doctype html><html><body>
  <input aria-label="Search mail" />
  <div role="dialog" aria-label="New Message">
    <div role="combobox" aria-label="To recipients"><span email="dana@customer.example">Dana</span></div>
    <div contenteditable="true" aria-label="Message Body">Hi Dana, the invoice is attached.</div>
    <div role="button" aria-label="Bold" aria-pressed="false" style="display:inline-block;width:40px;height:20px">B</div>
    <div role="button" aria-label="Send ‪(Ctrl-Enter)‬" style="display:inline-block;width:80px;height:30px">Send</div>
    <div role="button" style="display:inline-block;width:30px;height:30px"><svg width="20" height="20"></svg></div>
  </div>
</body></html>`;

const CHECKOUT = `<!doctype html><html lang="en"><body>
  <form action="/checkout/place">
    <input autocomplete="cc-number" name="cardnumber" />
    <button type="button">Apply coupon</button>
    <p>Order total: $249.00</p>
    <button type="submit">Continue</button>
  </form>
</body></html>`;

const DOCS = `<!doctype html><html><body>
  <form action="/search"><input name="q" aria-label="Search docs" /></form>
  <a href="/guide/2">Next chapter</a>
  <button>Subscribe</button>
  <button>Buy now</button>
  <button>Send me a code</button>
</body></html>`;

const GMAIL_REGIONS = `<!doctype html><html><body>
  <header>
    <form role="search"><input type="search" aria-label="Search mail" id="search"></form>
    <button id="archive">Archive</button>
    <button id="refresh" aria-label="Refresh">R</button>
    <button id="label">Work</button>
  </header>
  <main>
    <div role="dialog" aria-label="New Message">
      <div role="combobox" aria-label="To recipients"><span email="dana@customer.example">Dana</span></div>
      <div contenteditable="true" aria-label="Message Body" id="body">Hi Dana</div>
      <div role="toolbar"><button id="bold">Bold</button></div>
      <button id="dispatch" type="button">Dispatch</button>
      <button id="send">Send</button>
    </div>
  </main>
</body></html>`;

const CHECKOUT_REGIONS = `<!doctype html><html><body>
  <header><nav><button id="account">Account</button></nav></header>
  <form action="/checkout/place">
    <input name="coupon" aria-label="Coupon">
    <button type="button" id="coupon">Apply coupon</button>
    <p>Order total: $249.00</p>
    <button type="submit">Continue</button>
  </form>
</body></html>`;

const pages: Record<string, string> = {
  "https://mail.google.com/mail/u/1/": GMAIL_REGIONS,
  "https://shop.example.test/checkout/regions": CHECKOUT_REGIONS,
  "https://mail.google.com/mail/u/0/": GMAIL,
  "https://shop.example.test/checkout/review": CHECKOUT,
  "https://docs.example.test/guide": DOCS,
};

let browser: Browser;
let page: Page;

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage();
  await page.route("**/*", (route) => {
    const url = route.request().url();
    const body = pages[url];
    return body === undefined
      ? route.fulfill({ status: 204, body: "" })
      : route.fulfill({ status: 200, contentType: "text/html", body });
  });
});

afterAll(async () => {
  await browser?.close();
});

const probeOn = async (url: string, spec: ProbeTargetSpec, before?: () => Promise<void>) => {
  if (page.url() !== url) await page.goto(url);
  if (before !== undefined) await before();
  return decodeProbe(await page.evaluate(probeExpression(spec)));
};

const classifyClick = async (url: string, locator: string, site = NO_SITE_CAPABILITY) => {
  if (page.url() !== url) await page.goto(url);
  const box = (await page.locator(locator).boundingBox())!;
  const probe = await probeOn(url, {
    kind: "point",
    x: box.x + box.width / 2,
    y: box.y + box.height / 2,
  });
  return classifyPageAction({ operation: "click", input: { locator }, url, probe, site });
};

describe("fix1 F1: the page probe in a real Chromium", () => {
  it("Gmail: Send and an unnamed composer button are messages; Bold is not", async () => {
    const url = "https://mail.google.com/mail/u/0/";
    const send = await classifyClick(url, "[aria-label^='Send']");
    expect(send.risk).toBe("people");
    expect(send.recipient).toBe("unknown");
    expect(send.preview?.recipients).toEqual(["dana@customer.example"]);
    expect(send.preview?.body).toBe("Hi Dana, the invoice is attached.");
    expect((await classifyClick(url, "[aria-label=Bold]")).risk).toBe("input");
    expect((await classifyClick(url, "[role=button]:not([aria-label])")).risk).toBe("people");
  });

  it("Gmail: Enter in the message box asks, Enter in search does not", async () => {
    const url = "https://mail.google.com/mail/u/0/";
    const press = async (locator: string, modifiers: Array<string> = []) =>
      classifyPageAction({
        operation: "press",
        input: { key: "Enter", modifiers },
        url,
        probe: await probeOn(url, { kind: "focus" }, () => page.locator(locator).focus()),
        site: NO_SITE_CAPABILITY,
      }).risk;
    expect(await press("[aria-label='Message Body']", ["Control"])).toBe("people");
    expect(await press("[aria-label='Message Body']")).toBe("people");
    expect(await press("[aria-label='Search mail']")).toBe("input");
  });

  it("checkout: Continue is money with its amount, and so is any other commit control (Apply coupon)", async () => {
    const url = "https://shop.example.test/checkout/review";
    const pay = await classifyClick(url, "button[type=submit]");
    expect(pay.risk).toBe("money");
    expect(pay.preview?.amount).toEqual({ value: 249, currency: "USD", payee: null });
    expect((await classifyClick(url, "text=Apply coupon")).risk).toBe("money");
  });

  it("ordinary page: links, Subscribe and Send me a code stay input; Buy now is money", async () => {
    const url = "https://docs.example.test/guide";
    expect((await classifyClick(url, "text=Next chapter")).risk).toBe("input");
    expect((await classifyClick(url, "text=Subscribe")).risk).toBe("input");
    expect((await classifyClick(url, "text=Send me a code")).risk).toBe("input");
    expect((await classifyClick(url, "text=Buy now")).risk).toBe("money");
  });

  it("a point click reads the element at that point", async () => {
    const url = "https://mail.google.com/mail/u/0/";
    await page.goto(url);
    const box = (await page.locator("[aria-label^='Send']").boundingBox())!;
    const probe = await probeOn(url, {
      kind: "point",
      x: box.x + box.width / 2,
      y: box.y + box.height / 2,
    });
    expect(probe?.target?.name).toContain("Send");
  });
});

describe("fix1 F1: classification without a page", () => {
  const scriptOn = (url: string, scriptsAllowed: boolean, site = NO_SITE_CAPABILITY) =>
    classifyPageAction({
      operation: "scriptWrite",
      input: { expression: "document.title" },
      url,
      probe: decodeProbe({ url, checkout: [], compose: [], target: null }),
      site,
      scriptsAllowed,
    });

  it("fix4 R1 (guarantee 2): page-writing scripts are edits on listed hosts and asked about elsewhere, whatever the page", () => {
    for (const url of [
      "https://mail.google.com/mail/u/0/",
      "https://checkout.stripe.com/c/pay/cs_1",
      "https://docs.example.test/guide",
    ]) {
      expect(scriptOn(url, false).risk, url).toBe("destructive");
      expect(scriptOn(url, false).preview?.body).toBe("document.title");
    }
    expect(scriptOn("http://localhost:5173/checkout", true).risk).toBe("submit");
    expect(
      scriptOn("https://app.gohighlevel.com/", false, { money: true, people: true }).risk,
    ).toBe("destructive");
  });

  it("dialog accepts follow the dialog text and the page", () => {
    const accept = (url: string, message: string) =>
      classifyPageAction({
        operation: "dialog",
        input: { accept: true },
        url,
        probe: null,
        site: NO_SITE_CAPABILITY,
        dialogMessage: message,
      }).risk;
    expect(accept("https://docs.example.test/", "Pay $40 now?")).toBe("money");
    expect(accept("https://docs.example.test/", "Send this message to 3 people?")).toBe("people");
    expect(accept("https://shop.example.test/checkout", "Are you sure?")).toBe("money");
    expect(accept("https://docs.example.test/", "Leave this page?")).toBe("input");
  });

  it("navigation, typing and reads never ask; a failed probe fails closed only on a checkout", () => {
    for (const operation of ["navigate", "type", "select", "scroll", "status"] as const) {
      expect(
        classifyPageAction({
          operation,
          input: {},
          url: "https://shop.example.test/checkout",
          probe: null,
          site: NO_SITE_CAPABILITY,
        }).preview,
      ).toBeNull();
    }
    const click = (url: string) =>
      classifyPageAction({
        operation: "click",
        input: { locator: "aria-ref=e1" },
        url,
        probe: null,
        site: NO_SITE_CAPABILITY,
      }).risk;
    expect(click("https://shop.example.test/checkout/review")).toBe("money");
    expect(click("https://docs.example.test/guide")).toBe("input");
  });

  it("the fingerprint changes with the address (query and hash), message text, recipients or amount", () => {
    const base = {
      url: "https://mail.google.com/mail/u/0/",
      checkout: [],
      compose: ["message-field"],
      target: { tag: "div", role: "button", name: "Send", dialog: "New Message" },
      recipients: ["a@example.test"],
      body: "hello",
      amount: null,
    };
    const print = (probe: Record<string, unknown>) =>
      classifyPageAction({
        operation: "click",
        input: { locator: "aria-ref=e1" },
        url: base.url,
        probe: decodeProbe(probe),
        site: NO_SITE_CAPABILITY,
      }).fingerprint;
    expect(print(base)).not.toBeNull();
    expect(print({ ...base, url: `${base.url}#inbox?compose=abc` })).not.toBe(print(base));
    expect(print({ ...base, body: "hello!" })).not.toBe(print(base));
    expect(print({ ...base, recipients: ["b@example.test"] })).not.toBe(print(base));
  });
});

describe("fix7 R1 (guarantee 4): region rules without a page", () => {
  const control = (overrides: Record<string, unknown>) => ({
    tag: "button",
    role: "button",
    type: "button",
    name: "Dispatch",
    href: null,
    editable: false,
    multiline: false,
    submit: false,
    inForm: false,
    frame: false,
    dialog: null,
    messageField: false,
    recipientField: false,
    ...overrides,
  });
  const click = (
    target: Record<string, unknown> | null,
    page: { compose?: Array<string>; checkout?: Array<string>; moneyEvidence?: number } = {},
    site: SiteCapability = NO_SITE_CAPABILITY,
  ) => {
    const url = "https://portal.example.test/inbox";
    return classifyPageAction({
      operation: "click",
      input: { locator: "aria-ref=e1" },
      url,
      probe: decodeProbe({
        url,
        checkout: page.checkout ?? [],
        compose: page.compose ?? [],
        moneyEvidence: page.moneyEvidence ?? 0,
        target,
        recipients: [],
        body: "Hi Dana",
        amount: null,
      }),
      site,
    }).risk;
  };
  const people = { money: false, people: true };
  const money = { money: true, people: false };

  it("a Dispatch button whose form holds a message sends; with no scope on a message site it is ordinary", () => {
    const composer = { scope: "form", scopeMessage: true };
    expect(click(control(composer), { compose: ["message-field"] })).toBe("people");
    expect(click(control(composer), {}, people)).toBe("people");
    expect(click(control({}), { compose: ["message-field"] }, people)).toBe("input");
  });

  it("money sites: every commit pays, whatever evidence the page shows; elsewhere evidence decides", () => {
    expect(click(control({ scope: "form", scopeMoney: true }), { moneyEvidence: 1 }, money)).toBe(
      "money",
    );
    expect(click(control({}), { moneyEvidence: 1 }, money)).toBe("money");
    expect(click(control({ name: "Next" }), { moneyEvidence: 0 }, money)).toBe("money");
    expect(click(control({ scope: "form", scopeMoney: true }), { moneyEvidence: 1 })).toBe("money");
    expect(click(control({}), { moneyEvidence: 1 })).toBe("input");
  });

  it("site skills' named send and pay controls always count", () => {
    expect(
      click(control({ name: "Ship it" }), {}, { ...people, messageControls: ["ship it"] }),
    ).toBe("people");
    expect(
      click(
        control({ name: "Confirm" }),
        { moneyEvidence: 1 },
        { ...money, moneyControls: ["Confirm"] },
      ),
    ).toBe("money");
  });

  it("non-commits stay input inside scopes: Cancel, Close, Back, links, selection, editing, toggles, search", () => {
    const inside = { scope: "form", scopeMessage: true, scopeMoney: true };
    const cases = [
      control({ ...inside, name: "Cancel" }),
      control({ ...inside, name: "Close" }),
      control({ ...inside, name: "Back" }),
      control({ ...inside, tag: "a", role: "link", name: "Invoices", href: "/invoices" }),
      control({ ...inside, role: "option", name: "Dana Lee" }),
      control({ ...inside, tag: "textarea", role: "textbox", name: "Message", editable: true }),
      control({ ...inside, name: "Bold", toggle: true }),
      control({ ...inside, name: "Go", inSearch: true }),
    ];
    for (const target of cases) {
      expect(
        click(target, { compose: ["message-field"], moneyEvidence: 1 }, people),
        target.name,
      ).toBe("input");
      expect(click(target, { moneyEvidence: 1 }, money), target.name).toBe("input");
    }
  });
});

describe("fix7 R1 (guarantee 4): commit regions on message and money surfaces", () => {
  const gmail = "https://mail.google.com/mail/u/1/";
  const enterIn = async (url: string, locator: string) =>
    classifyPageAction({
      operation: "press",
      input: { key: "Enter" },
      url,
      probe: await probeOn(url, { kind: "focus" }, () => page.locator(locator).focus()),
      site: NO_SITE_CAPABILITY,
    }).risk;

  it("ordinary Gmail controls outside the composer stay free: Archive, Refresh, a label, search Enter", async () => {
    for (const locator of ["#archive", "#refresh", "#label"])
      expect((await classifyClick(gmail, locator)).risk, locator).toBe("input");
    expect(await enterIn(gmail, "#search")).toBe("input");
  });

  it("inside the composer Dispatch, Send and Enter in the body send; Bold does not", async () => {
    for (const locator of ["#dispatch", "#send"])
      expect((await classifyClick(gmail, locator)).risk, locator).toBe("people");
    expect(await enterIn(gmail, "#body")).toBe("people");
    expect((await classifyClick(gmail, "#bold")).risk).toBe("input");
  });

  it("checkout: Apply coupon pays, and so does the header nav button on a checkout surface", async () => {
    const url = "https://shop.example.test/checkout/regions";
    expect((await classifyClick(url, "#coupon")).risk).toBe("money");
    expect((await classifyClick(url, "#account")).risk).toBe("money");
  });
});
