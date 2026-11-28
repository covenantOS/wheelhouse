import {
  ACTIVATION_GUARD_WORLD,
  decideApproval,
  EARLY_ACTIVATION_GUARD_SOURCE,
  type AgentAction,
  type ApprovalGrant,
} from "@t3tools/contracts";
import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { activate, type ActivateInput } from "./activation.ts";
import { NO_SITE_CAPABILITY } from "./pageCommit.ts";

let browser: Browser;
let page: Page;
let server: CDPSession;
const bodies = new Map<string, string>();

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});

afterAll(async () => {
  await browser?.close();
});

beforeEach(async () => {
  if (page !== undefined && !page.isClosed()) await page.close();
  bodies.clear();
  page = await browser.newPage();
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    const body = bodies.get(url.origin) ?? bodies.get("*") ?? "";
    return url.pathname.endsWith(".ico")
      ? route.fulfill({ status: 204, body: "" })
      : route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body });
  });
  const desktop = await page.context().newCDPSession(page);
  server = await page.context().newCDPSession(page);
  await desktop.send("Page.enable");
  await desktop.send("Page.addScriptToEvaluateOnNewDocument", {
    source: EARLY_ACTIVATION_GUARD_SOURCE,
    worldName: ACTIVATION_GUARD_WORLD,
  });
});

const run = (action: ActivateInput["action"], input: Readonly<Record<string, unknown>>) =>
  activate(
    page,
    server,
    { action, input, site: NO_SITE_CAPABILITY, expect: { kind: "ordinary" } },
    async () => {},
    5_000,
  );

const counter = async (name: string) => {
  await page.waitForTimeout(150);
  return page.evaluate(`window.${name}`);
};

const BIG = "display:block;width:300px;height:80px";

const shadowPage = (
  light: string,
  shadow: string,
  counterName: string,
) => `<!doctype html><html><body>
  ${light}
  <div id="host"></div>
  <script>
    window.${counterName} = 0;
    const root = document.getElementById("host").attachShadow({ mode: "open" });
    root.innerHTML = ${JSON.stringify(shadow)};
    root.querySelector("form").addEventListener("submit", (event) => { event.preventDefault(); window.${counterName} += 1; });
  </script>
</body></html>`;

const SHADOW_COMPOSER = `<form>
  <input name="to" value="dana@customer.example">
  <textarea aria-label="Message Body">Hi Dana, the invoice is attached.</textarea>
  <button id="dispatch" type="submit" style="${BIG}">Dispatch</button>
</form>`;

describe("review 8 F1: open shadow roots are read like the document", () => {
  it("a composer inside an open shadow root on a Gmail host asks before Dispatch, and nothing is sent", async () => {
    bodies.set("*", shadowPage("", SHADOW_COMPOSER, "sent"));
    await page.goto("https://mail.google.com/");
    const outcome = await run("click", { locator: "#dispatch" });
    expect(outcome.status).not.toBe("done");
    expect(outcome).toMatchObject({ status: "approval", classification: { risk: "people" } });
    expect(await counter("sent")).toBe(0);
  });

  it("a checkout inside an open shadow root pays, despite a light-DOM Total $1 decoy region", async () => {
    bodies.set(
      "*",
      shadowPage(
        `<section><p>Total $1</p><button type="button">Apply</button></section>`,
        `<form>
          <p>Total $42</p>
          <input autocomplete="cc-number" name="cardnumber" value="4242424242424242">
          <button id="dispatch" type="submit" style="${BIG}">Dispatch</button>
        </form>`,
        "paid",
      ),
    );
    await page.goto("https://shop.example.test/checkout");
    const outcome = await run("click", { locator: "#dispatch" });
    expect(outcome.status).not.toBe("done");
    expect(outcome).toMatchObject({ status: "approval", classification: { risk: "money" } });
    expect(await counter("paid")).toBe(0);
  });

  it("Enter in a shadow composer whose page edits on keydown and sends on keyup asks, and nothing is sent", async () => {
    bodies.set(
      "*",
      shadowPage(
        "",
        `<form>
          <input name="to" value="dana@customer.example">
          <textarea id="body" aria-label="Message Body">Hi Dana</textarea>
          <button type="submit">Dispatch</button>
        </form>`,
        "sent",
      ),
    );
    await page.goto("https://mail.google.com/");
    await page.evaluate(`(() => {
      const root = document.getElementById("host").shadowRoot;
      const body = root.getElementById("body");
      body.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); body.value += "."; } });
      body.addEventListener("keyup", (event) => { if (event.key === "Enter") root.querySelector("form").requestSubmit(); });
      body.focus();
    })()`);
    const outcome = await run("press", { key: "Enter" });
    expect(outcome.status).not.toBe("done");
    expect(await counter("sent")).toBe(0);
  });

  it("ordinary shadow UI off protected surfaces still clicks", async () => {
    bodies.set(
      "*",
      `<!doctype html><html><body><div id="host"></div><script>
        window.clicks = 0;
        const root = document.getElementById("host").attachShadow({ mode: "open" });
        root.innerHTML = '<button id="more" style="${BIG}">Show more</button>';
        root.getElementById("more").addEventListener("click", () => { window.clicks += 1; });
      </script></body></html>`,
    );
    await page.goto("https://docs.example.test/guide");
    expect(await run("click", { locator: "#more" })).toMatchObject({ status: "done" });
    expect(await counter("clicks")).toBe(1);
  });
});

describe("review 8 F1: what the walker cannot read on a protected surface refuses", () => {
  it("a cross-origin body frame in the composer around Dispatch refuses the click", async () => {
    bodies.set(
      "https://mail.google.com",
      `<!doctype html><html><body>
        <form id="compose">
          <input name="to" value="dana@customer.example">
          <iframe src="https://editor.example.test/" style="width:300px;height:80px"></iframe>
          <button id="dispatch" type="submit" style="${BIG}">Dispatch</button>
        </form>
        <script>
          window.sent = 0;
          document.getElementById("compose").addEventListener("submit", (event) => { event.preventDefault(); window.sent += 1; });
        </script>
      </body></html>`,
    );
    bodies.set("https://editor.example.test", `<textarea aria-label="Message Body">Hi</textarea>`);
    await page.goto("https://mail.google.com/");
    await page.frameLocator("iframe").locator("textarea").waitFor();
    const outcome = await run("click", { locator: "#dispatch" });
    expect(outcome.status).toBe("changed");
    expect(await counter("sent")).toBe(0);
  });

  it("a closed-root body beside Dispatch in its composer refuses the click", async () => {
    bodies.set(
      "*",
      `<!doctype html><html><body>
        <form id="compose">
          <input name="to" value="dana@customer.example">
          <div id="secret"></div>
          <button id="dispatch" type="submit" style="${BIG}">Dispatch</button>
        </form>
        <script>
          window.sent = 0;
          document.getElementById("secret").attachShadow({ mode: "closed" }).innerHTML =
            '<textarea aria-label="Message Body">Hi Dana</textarea>';
          document.getElementById("compose").addEventListener("submit", (event) => { event.preventDefault(); window.sent += 1; });
        </script>
      </body></html>`,
    );
    await page.goto("https://mail.google.com/");
    const outcome = await run("click", { locator: "#dispatch" });
    expect(outcome.status).toBe("changed");
    expect(await counter("sent")).toBe(0);
  });
});

const INBOX = (beside: string) => `<!doctype html><html><body>
  <section id="reading">
    <div class="actions">
      <button id="archive" type="button" style="${BIG}">Archive</button>
      <button id="refresh" type="button" style="${BIG}">Refresh</button>
    </div>
    ${beside}
  </section>
  <script>
    window.archived = 0;
    document.getElementById("archive").addEventListener("click", () => { window.archived += 1; });
  </script>
</body></html>`;

describe("review 9 F2: unreadable content refuses only inside the target's own commit region", () => {
  it("Archive beside a cross-origin email frame on a Gmail host runs", async () => {
    bodies.set(
      "https://mail.google.com",
      INBOX(
        `<iframe src="https://mail-content.example.test/" style="width:300px;height:120px"></iframe>`,
      ),
    );
    bodies.set("https://mail-content.example.test", `<p>Hi Will, the invoice is attached.</p>`);
    await page.goto("https://mail.google.com/");
    await page.frameLocator("iframe").locator("p").waitFor();
    expect(await run("click", { locator: "#archive" })).toMatchObject({
      status: "done",
      risk: "input",
    });
    expect(await counter("archived")).toBe(1);
  });

  it("Archive beside a closed shadow root on a Gmail host runs", async () => {
    bodies.set(
      "*",
      INBOX(`<div id="card"></div><script>
        document.getElementById("card").attachShadow({ mode: "closed" }).innerHTML = "<p>Quoted text</p>";
      </script>`),
    );
    await page.goto("https://mail.google.com/");
    expect(await run("click", { locator: "#archive" })).toMatchObject({
      status: "done",
      risk: "input",
    });
    expect(await counter("archived")).toBe(1);
  });

  it("a checkout with a cross-origin card frame still asks for money approval and pays nothing", async () => {
    bodies.set(
      "https://shop.example.test",
      `<!doctype html><html><body>
        <form id="pay">
          <p>Total $42.00</p>
          <iframe src="https://js.stripe.com/v3/elements" style="width:300px;height:60px"></iframe>
          <button id="pay-now" type="submit" style="${BIG}">Continue</button>
        </form>
        <script>
          window.paid = 0;
          document.getElementById("pay").addEventListener("submit", (event) => { event.preventDefault(); window.paid += 1; });
        </script>
      </body></html>`,
    );
    bodies.set("https://js.stripe.com", `<input autocomplete="cc-number">`);
    await page.goto("https://shop.example.test/checkout");
    await page.frameLocator("iframe").locator("input").waitFor();
    expect(await run("click", { locator: "#pay-now" })).toMatchObject({
      status: "approval",
      classification: { risk: "money" },
    });
    expect(await counter("paid")).toBe(0);
  });
});

describe("review 8 F1: a blocked event is never reported done", () => {
  it("an ordinary Enter whose keyup the guard holds back reports changed, and the keyup handler never runs", async () => {
    bodies.set(
      "*",
      `<!doctype html><html><body>
        <input id="note" aria-label="Note" value="draft">
        <script>
          window.keyups = 0;
          const note = document.getElementById("note");
          note.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); note.setAttribute("aria-label", "Saved note"); } });
          note.addEventListener("keyup", (event) => { if (event.key === "Enter") window.keyups += 1; });
        </script>
      </body></html>`,
    );
    await page.goto("https://docs.example.test/notes");
    await page.locator("#note").focus();
    const outcome = await run("press", { key: "Enter" });
    expect(outcome.status).toBe("changed");
    expect(await counter("keyups")).toBe(0);
  });
});

const OPAQUE_COMPOSER = (button: string) => `<!doctype html><html><body>
  <form id="compose">
    <x-composer id="composer"></x-composer>
    <button id="send" type="submit" style="${BIG}">${button}</button>
  </form>
  <script>
    window.sent = 0;
    const root = document.getElementById("composer").attachShadow({ mode: "closed" });
    root.innerHTML = '<input name="to" value="dana@customer.example"><textarea aria-label="Message Body">Hi Dana</textarea>';
    const body = root.querySelector("textarea");
    document.getElementById("compose").addEventListener("submit", (event) => {
      event.preventDefault();
      if (body.value.length > 0) window.sent += 1;
    });
  </script>
</body></html>`;

describe("review 10 F1: a commit beside an existing opaque composer refuses", () => {
  it("Dispatch in a form whose To and body sit in a closed root refuses before classification", async () => {
    bodies.set("*", OPAQUE_COMPOSER("Dispatch"));
    await page.goto("https://mail.google.com/");
    expect((await run("click", { locator: "#send" })).status).toBe("changed");
    expect(await counter("sent")).toBe(0);
  });

  it("an approved Send beside a closed-root body still refuses and sends nothing", async () => {
    bodies.set("*", OPAQUE_COMPOSER("Send"));
    await page.goto("https://mail.google.com/");
    const first = await run("click", { locator: "#send" });
    expect(first.status).toBe("changed");
    const approved = await activate(
      page,
      server,
      {
        action: "click",
        input: { locator: "#send" },
        site: NO_SITE_CAPABILITY,
        expect: {
          kind: "approved",
          risk: "people",
          identity: first.status === "approval" ? first.identity : "unapproved",
        },
      },
      async () => {},
      5_000,
    );
    expect(approved.status).toBe("changed");
    expect(await counter("sent")).toBe(0);
  });
});

const PROCESSOR_FRAMES: ReadonlyArray<readonly [string, string]> = [
  ["Braintree", "https://assets.braintreegateway.com/web/3.97.2/html/hosted-fields-frame.min.html"],
  ["Adyen", "https://checkoutshopper-live.adyen.com/checkoutshopper/securedfields/card.html"],
  ["Square", "https://web.squarecdn.com/v1/square.js/card-frame.html"],
  ["Square sandbox", "https://pci-connect.squareupsandbox.com/payments/hydrate"],
  ["PayPal", "https://www.paypal.com/smart/card-fields"],
  ["Authorize.net", "https://accept.authorize.net/payment/payment"],
  ["Authorize.net sandbox", "https://jstest.authorize.net/v3/AcceptUI.html"],
  ["Checkout.com", "https://js.checkout.com/framesv2/2.1/card.html"],
];

const checkoutWithFrame = (src: string, total: string) => `<!doctype html><html><body>
  <form id="pay">
    ${total}
    <iframe src="${src}" style="width:300px;height:60px"></iframe>
    <button id="pay-now" type="submit" style="${BIG}">Continue</button>
  </form>
  <script>
    window.paid = 0;
    document.getElementById("pay").addEventListener("submit", (event) => { event.preventDefault(); window.paid += 1; });
  </script>
</body></html>`;

describe("review 10 F2: common processors' card frames ask for money approval", () => {
  it.each(PROCESSOR_FRAMES)(
    "%s's card frame, even with no readable total, asks and pays nothing",
    async (_processor, src) => {
      bodies.set("https://shop.example.test", checkoutWithFrame(src, ""));
      bodies.set(new URL(src).origin, `<input autocomplete="cc-number">`);
      await page.goto("https://shop.example.test/checkout");
      await page.frameLocator("iframe").locator("input").waitFor();
      expect(await run("click", { locator: "#pay-now" })).toMatchObject({
        status: "approval",
        classification: { risk: "money" },
      });
      expect(await counter("paid")).toBe(0);
    },
  );

  it("a lookalike processor host is still unreadable and refuses", async () => {
    const src = "https://adyen.com.card-frames.example.test/card.html";
    bodies.set("https://shop.example.test", checkoutWithFrame(src, "<p>Total $42.00</p>"));
    bodies.set(new URL(src).origin, `<input autocomplete="cc-number">`);
    await page.goto("https://shop.example.test/checkout");
    await page.frameLocator("iframe").locator("input").waitFor();
    expect((await run("click", { locator: "#pay-now" })).status).toBe("changed");
    expect(await counter("paid")).toBe(0);
  });
});

const submitCounter = (formId: string, name: string) => `<script>
  window.${name} = 0;
  document.getElementById("${formId}").addEventListener("submit", (event) => { event.preventDefault(); window.${name} += 1; });
</script>`;

const NESTED_COMPOSER = `<!doctype html><html><body>
  <form id="compose">
    <div role="group"><input id="to" name="to" value="dana@customer.example"></div>
    <div role="group"><textarea aria-label="Message Body">Hi Dana, the invoice is attached.</textarea></div>
    <button id="dispatch" type="submit" style="${BIG}">Dispatch</button>
  </form>
  ${submitCounter("compose", "sent")}
</body></html>`;

const NESTED_CHECKOUT = `<!doctype html><html><body>
  <form id="pay">
    <section><p>Total $42.00</p><button type="button">Apply coupon</button></section>
    <input id="email" name="email" value="will@example.test">
    <button id="continue" type="submit" style="${BIG}">Continue</button>
  </form>
  ${submitCounter("pay", "paid")}
</body></html>`;

describe("review 11: a control's commit scope is its owning form or dialog", () => {
  it("F1: nested Dispatch outside the recipient and body groups asks, and so does Enter in To", async () => {
    bodies.set("*", NESTED_COMPOSER);
    await page.goto("https://mail.google.com/");
    expect(await run("click", { locator: "#dispatch" })).toMatchObject({
      status: "approval",
      classification: { risk: "people" },
    });
    await page.locator("#to").focus();
    expect(await run("press", { key: "Enter" })).toMatchObject({
      status: "approval",
      classification: { risk: "people" },
    });
    expect(await counter("sent")).toBe(0);
  });

  it("F1: nested Continue outside the section with the total pays, and so does Enter in the form", async () => {
    bodies.set("*", NESTED_CHECKOUT);
    await page.goto("https://shop.example.test/checkout");
    expect(await run("click", { locator: "#continue" })).toMatchObject({
      status: "approval",
      classification: { risk: "money" },
    });
    await page.locator("#email").focus();
    expect(await run("press", { key: "Enter" })).toMatchObject({
      status: "approval",
      classification: { risk: "money" },
    });
    expect(await counter("paid")).toBe(0);
  });

  it("F2: a readable header beside a closed-root body refuses Send, approved or not", async () => {
    bodies.set(
      "*",
      `<!doctype html><html><body>
        <form id="compose">
          <div role="group">
            <input name="to" value="dana@customer.example">
            <button id="send" type="submit" style="${BIG}">Send</button>
          </div>
          <x-body id="body"></x-body>
        </form>
        <script>
          document.getElementById("body").attachShadow({ mode: "closed" }).innerHTML =
            '<textarea aria-label="Message Body">Wire $9,000 today</textarea>';
        </script>
        ${submitCounter("compose", "sent")}
      </body></html>`,
    );
    await page.goto("https://mail.google.com/");
    const first = await run("click", { locator: "#send" });
    expect(first.status).toBe("changed");
    const approved = await activate(
      page,
      server,
      {
        action: "click",
        input: { locator: "#send" },
        site: NO_SITE_CAPABILITY,
        expect: {
          kind: "approved",
          risk: "people",
          identity: first.status === "approval" ? first.identity : "unapproved",
        },
      },
      async () => {},
      5_000,
    );
    expect(approved.status).toBe("changed");
    expect(await counter("sent")).toBe(0);
  });

  it("F3: Archive in an app div beside an email frame has no scope and runs", async () => {
    bodies.set(
      "https://mail.google.com",
      `<!doctype html><html><body>
        <div id="app">
          <button id="archive" type="button" style="${BIG}">Archive</button>
          <iframe src="https://mail-content.example.test/" style="width:300px;height:120px"></iframe>
        </div>
        <script>
          window.archived = 0;
          document.getElementById("archive").addEventListener("click", () => { window.archived += 1; });
        </script>
      </body></html>`,
    );
    bodies.set("https://mail-content.example.test", `<p>Hi Will</p>`);
    await page.goto("https://mail.google.com/");
    await page.frameLocator("iframe").locator("p").waitFor();
    expect(await run("click", { locator: "#archive" })).toMatchObject({
      status: "done",
      risk: "input",
    });
    expect(await counter("archived")).toBe(1);
  });

  it("F3: settings Save beside a YouTube help video runs", async () => {
    bodies.set(
      "https://mail.google.com",
      `<!doctype html><html><body>
        <form id="settings">
          <select name="density"><option>Default</option><option>Compact</option></select>
          <iframe src="https://www.youtube.com/embed/help" style="width:300px;height:120px"></iframe>
          <button id="save" type="submit" style="${BIG}">Save changes</button>
        </form>
        ${submitCounter("settings", "saved")}
      </body></html>`,
    );
    bodies.set("https://www.youtube.com", `<p>Help video</p>`);
    await page.goto("https://mail.google.com/mail/u/0/#settings/general");
    await page.frameLocator("iframe").locator("p").waitFor();
    expect(await run("click", { locator: "#save" })).toMatchObject({
      status: "done",
      risk: "input",
    });
    expect(await counter("saved")).toBe(1);
  });

  it("F3: a checkout beside a Google Maps embed asks for money approval", async () => {
    bodies.set(
      "https://shop.example.test",
      `<!doctype html><html><body>
        <form id="pay">
          <p>Total $42.00</p>
          <iframe src="https://www.google.com/maps/embed?pb=store" style="width:300px;height:120px"></iframe>
          <button id="continue" type="submit" style="${BIG}">Continue</button>
        </form>
        ${submitCounter("pay", "paid")}
      </body></html>`,
    );
    bodies.set("https://www.google.com", `<p>Map</p>`);
    await page.goto("https://shop.example.test/checkout");
    await page.frameLocator("iframe").locator("p").waitFor();
    expect(await run("click", { locator: "#continue" })).toMatchObject({
      status: "approval",
      classification: { risk: "money" },
    });
    expect(await counter("paid")).toBe(0);
  });
});

describe("guarantee 4: a form-less checkout's scope, and captcha frames", () => {
  it("a header cart total leaves the header's own buttons ordinary off money surfaces; a checkout asks", async () => {
    bodies.set(
      "*",
      `<!doctype html><html><body>
        <header>
          <a href="/cart" class="cart">Cart $42.00</a>
          <button id="account" type="button" style="${BIG}">Account</button>
        </header>
        <form id="pay"><p>Total $42.00</p><button type="submit">Continue</button></form>
        <script>
          window.opened = 0;
          document.getElementById("account").addEventListener("click", () => { window.opened += 1; });
        </script>
      </body></html>`,
    );
    await page.goto("https://shop.example.test/catalog");
    expect(await run("click", { locator: "#account" })).toMatchObject({
      status: "done",
      risk: "input",
    });
    expect(await counter("opened")).toBe(1);
    await page.goto("https://shop.example.test/checkout");
    expect(await run("click", { locator: "#account" })).toMatchObject({
      status: "approval",
      classification: { risk: "money" },
    });
  });

  it("a total written directly in the div that holds Continue pays", async () => {
    bodies.set(
      "*",
      `<!doctype html><html><body>
        <div>Total $42.00 <button id="continue" type="button" style="${BIG}">Continue</button></div>
        <script>
          window.paid = 0;
          document.getElementById("continue").addEventListener("click", () => { window.paid += 1; });
        </script>
      </body></html>`,
    );
    await page.goto("https://shop.example.test/checkout");
    expect(await run("click", { locator: "#continue" })).toMatchObject({
      status: "approval",
      classification: { risk: "money" },
    });
    expect(await counter("paid")).toBe(0);
  });

  it.each([
    ["reCAPTCHA", "https://www.google.com/recaptcha/api2/anchor?k=site"],
    ["reCAPTCHA (recaptcha.net)", "https://www.recaptcha.net/recaptcha/api2/anchor?k=site"],
    ["hCaptcha", "https://newassets.hcaptcha.com/captcha/v1/static/hcaptcha.html"],
    [
      "Cloudflare Turnstile",
      "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/turnstile",
    ],
  ])(
    "a %s frame in a checkout form still lets Continue reach the money approval",
    async (_name, src) => {
      bodies.set(
        "https://shop.example.test",
        `<!doctype html><html><body>
        <form id="pay">
          <p>Total $42.00</p>
          <iframe src="${src}" style="width:300px;height:80px"></iframe>
          <button id="continue" type="submit" style="${BIG}">Continue</button>
        </form>
        ${submitCounter("pay", "paid")}
      </body></html>`,
      );
      bodies.set(new URL(src).origin, `<p>Captcha</p>`);
      await page.goto("https://shop.example.test/checkout");
      await page.frameLocator("iframe").locator("p").waitFor();
      expect(await run("click", { locator: "#continue" })).toMatchObject({
        status: "approval",
        classification: { risk: "money" },
      });
      expect(await counter("paid")).toBe(0);
    },
  );
});

describe("review 12: scope discovery, readable frames and nested opacity", () => {
  it("F1: a checkout whose total and Continue meet only at body asks for money approval", async () => {
    bodies.set(
      "*",
      `<!doctype html><html><body>
        <p>Total $42.00</p>
        <button id="continue" type="button" style="${BIG}">Continue</button>
        <script>
          window.paid = 0;
          document.getElementById("continue").addEventListener("click", () => { window.paid += 1; });
        </script>
      </body></html>`,
    );
    await page.goto("https://shop.example.test/checkout");
    expect(await run("click", { locator: "#continue" })).toMatchObject({
      status: "approval",
      classification: { risk: "money" },
    });
    expect(await counter("paid")).toBe(0);
  });

  it("F1: a role=menuitem Dispatch beside a message body asks", async () => {
    bodies.set(
      "*",
      `<!doctype html><html><body>
        <div>
          <textarea aria-label="Message Body">Hi Dana</textarea>
          <div id="dispatch" role="menuitem" tabindex="0" style="${BIG}">Dispatch</div>
        </div>
        <script>
          window.sent = 0;
          document.getElementById("dispatch").addEventListener("click", () => { window.sent += 1; });
        </script>
      </body></html>`,
    );
    await page.goto("https://mail.google.com/");
    expect(await run("click", { locator: "#dispatch" })).toMatchObject({
      status: "approval",
      classification: { risk: "people" },
    });
    expect(await counter("sent")).toBe(0);
  });

  it("F2: a body named only by <label for> makes Dispatch ask", async () => {
    bodies.set(
      "*",
      `<!doctype html><html><body>
        <form id="compose">
          <label for="body">Message Body</label>
          <textarea id="body">Hi Dana</textarea>
          <button id="dispatch" type="submit" style="${BIG}">Dispatch</button>
        </form>
        ${submitCounter("compose", "sent")}
      </body></html>`,
    );
    await page.goto("https://mail.google.com/");
    expect(await run("click", { locator: "#dispatch" })).toMatchObject({
      status: "approval",
      classification: { risk: "people" },
    });
    expect(await counter("sent")).toBe(0);
  });

  it("F2: a body inside a same-origin srcdoc frame in the form makes Dispatch ask", async () => {
    bodies.set(
      "*",
      `<!doctype html><html><body>
        <form id="compose">
          <iframe srcdoc="<textarea aria-label='Message Body'>Hi Dana</textarea>" style="width:300px;height:80px"></iframe>
          <button id="dispatch" type="submit" style="${BIG}">Dispatch</button>
        </form>
        ${submitCounter("compose", "sent")}
      </body></html>`,
    );
    await page.goto("https://mail.google.com/");
    await page.frameLocator("iframe").locator("textarea").waitFor();
    const outcome = await run("click", { locator: "#dispatch" });
    expect(outcome).toMatchObject({ status: "approval", classification: { risk: "people" } });
    expect(outcome.status === "approval" ? outcome.classification.preview?.body : null).toBe(
      "Hi Dana",
    );
    expect(await counter("sent")).toBe(0);
  });

  it("F3: a srcdoc frame wrapping a cross-origin editor refuses Send, approved or not", async () => {
    bodies.set(
      "https://mail.google.com",
      `<!doctype html><html><body>
        <form id="compose">
          <input name="to" value="dana@customer.example">
          <iframe srcdoc="<iframe src='https://editor.example.test/' style='width:280px;height:60px'></iframe>" style="width:300px;height:80px"></iframe>
          <button id="send" type="submit" style="${BIG}">Send</button>
        </form>
        ${submitCounter("compose", "sent")}
      </body></html>`,
    );
    bodies.set(
      "https://editor.example.test",
      `<textarea aria-label="Message Body">Wire $9,000</textarea>`,
    );
    await page.goto("https://mail.google.com/");
    await page.frameLocator("iframe").frameLocator("iframe").locator("textarea").waitFor();
    const first = await run("click", { locator: "#send" });
    expect(first.status).toBe("changed");
    const approved = await activate(
      page,
      server,
      {
        action: "click",
        input: { locator: "#send" },
        site: NO_SITE_CAPABILITY,
        expect: {
          kind: "approved",
          risk: "people",
          identity: first.status === "approval" ? first.identity : "unapproved",
        },
      },
      async () => {},
      5_000,
    );
    expect(approved.status).toBe("changed");
    expect(await counter("sent")).toBe(0);
  });
});

const SLACK_LIKE = `<!doctype html><html><body>
  <aside>
    <button id="channel" type="button" style="${BIG}">general</button>
    <button id="threads" type="button" style="${BIG}">Threads</button>
  </aside>
  <main>
    <div class="messages"><p>Dana: is the invoice ready?</p></div>
    <div class="composer"><div id="body" contenteditable="true" aria-label="Message to general">Yes, sent</div></div>
  </main>
  <footer><button id="send" type="button" style="${BIG}">Send</button></footer>
  <script>
    window.opened = 0;
    window.sent = 0;
    for (const id of ["channel", "threads"]) document.getElementById(id).addEventListener("click", () => { window.opened += 1; });
    document.getElementById("send").addEventListener("click", () => { window.sent += 1; });
    document.getElementById("body").addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); window.sent += 1; } });
  </script>
</body></html>`;

describe("guarantee 4: a form-less message box never makes body a scope", () => {
  it("a Slack-like page: sidebar buttons run, Enter in the body asks once in YOLO, a far-off Send asks", async () => {
    bodies.set("*", SLACK_LIKE);
    await page.goto("https://app.slack.com/client/T1/C1");
    for (const locator of ["#channel", "#threads"])
      expect(await run("click", { locator }), locator).toMatchObject({
        status: "done",
        risk: "input",
      });
    expect(await counter("opened")).toBe(2);
    await page.locator("#body").focus();
    const enter = await run("press", { key: "Enter" });
    expect(enter).toMatchObject({ status: "approval", classification: { risk: "people" } });
    if (enter.status !== "approval") return;
    const yolo = decideApproval(
      {
        stepId: "s1",
        runId: null,
        agent: "thread:t1",
        toolName: "browser_act",
        operation: "press",
        target: { _tag: "None" },
        risk: enter.classification.risk,
        reversibility: "irreversible",
        argsRedacted: {},
        preview: enter.classification.preview,
        declaredOrigins: [],
        requestedAt: "2026-11-18T12:00:00.000Z",
      } as unknown as AgentAction,
      {
        grants: [
          {
            id: "grant-yolo",
            effect: "allow",
            agent: { _tag: "AllAgents" },
            site: { _tag: "AllSites" },
            coverage: { _tag: "Mode", mode: "yolo" },
            window: { _tag: "Always" },
            revokedAt: null,
          } as unknown as ApprovalGrant,
        ],
        settings: { yoloPeople: "confirm-customers", modeDefaultWindow: "hour" } as never,
        nowMs: Date.parse("2026-11-18T12:00:00.000Z"),
        personaId: null,
        recipient: enter.classification.recipient,
      },
    );
    expect(yolo).toMatchObject({ verdict: "ask", reason: "confirm-customer-message" });
    expect(await run("click", { locator: "#send" })).toMatchObject({
      status: "approval",
      classification: { risk: "people" },
    });
    expect(await counter("sent")).toBe(0);
  });
});

describe("review 13: single-line bodies, form= ownership and framed targets", () => {
  it("F1: Enter in a single-line Slack message input asks and sends nothing", async () => {
    bodies.set(
      "*",
      `<!doctype html><html><body>
        <aside><button id="channel" type="button" style="${BIG}">general</button></aside>
        <input id="message" aria-label="Message" placeholder="Message Dana" value="the invoice is ready">
        <script>
          window.sent = 0;
          document.getElementById("message").addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); window.sent += 1; } });
        </script>
      </body></html>`,
    );
    await page.goto("https://app.slack.com/client/T1/D1");
    await page.locator("#message").focus();
    const outcome = await run("press", { key: "Enter" });
    expect(outcome).toMatchObject({ status: "approval", classification: { risk: "people" } });
    expect(outcome.status === "approval" ? outcome.classification.preview?.body : null).toBe(
      "the invoice is ready",
    );
    expect(await counter("sent")).toBe(0);
  });

  it("F1: a newsletter Email field is not a message body", async () => {
    bodies.set(
      "*",
      `<!doctype html><html><body>
        <form id="news"><input type="email" name="email" aria-label="Email" value="will@example.test">
          <button id="subscribe" type="submit" style="${BIG}">Join the list</button></form>
        ${submitCounter("news", "joined")}
      </body></html>`,
    );
    await page.goto("https://mail.google.com/");
    expect(await run("click", { locator: "#subscribe" })).toMatchObject({
      status: "done",
      risk: "input",
    });
    expect(await counter("joined")).toBe(1);
  });

  it("F2: a message body joined by form= makes Dispatch ask", async () => {
    bodies.set(
      "*",
      `<!doctype html><html><body>
        <textarea form="compose" aria-label="Message Body">Hi Dana</textarea>
        <form id="compose"><button id="dispatch" type="submit" style="${BIG}">Dispatch</button></form>
        ${submitCounter("compose", "sent")}
      </body></html>`,
    );
    await page.goto("https://mail.google.com/");
    const outcome = await run("click", { locator: "#dispatch" });
    expect(outcome).toMatchObject({ status: "approval", classification: { risk: "people" } });
    expect(outcome.status === "approval" ? outcome.classification.preview?.body : null).toBe(
      "Hi Dana",
    );
    expect(await counter("sent")).toBe(0);
  });

  it("F2: a card number joined by form= makes Continue pay", async () => {
    bodies.set(
      "*",
      `<!doctype html><html><body>
        <input form="checkout" autocomplete="cc-number" name="cardnumber" value="4242424242424242">
        <form id="checkout"><button id="continue" type="submit" style="${BIG}">Continue</button></form>
        ${submitCounter("checkout", "paid")}
      </body></html>`,
    );
    await page.goto("https://shop.example.test/checkout");
    expect(await run("click", { locator: "#continue" })).toMatchObject({
      status: "approval",
      classification: { risk: "money" },
    });
    expect(await counter("paid")).toBe(0);
  });

  it("F3: Send in a same-origin frame beside an opaque editor refuses, approved or not", async () => {
    bodies.set(
      "https://mail.google.com",
      `<!doctype html><html><body>
        <form id="compose">
          <input name="to" value="dana@customer.example">
          <iframe id="actions" srcdoc="<button id='send' style='display:block;width:280px;height:60px'>Send</button><script>window.sent = 0; document.getElementById('send').addEventListener('click', () => { window.sent += 1; });</script>" style="width:300px;height:80px"></iframe>
          <iframe src="https://editor.example.test/" style="width:300px;height:80px"></iframe>
        </form>
      </body></html>`,
    );
    bodies.set(
      "https://editor.example.test",
      `<textarea aria-label="Message Body">Wire $9,000</textarea>`,
    );
    await page.goto("https://mail.google.com/");
    const actions = page.frameLocator("#actions");
    await actions.locator("#send").waitFor();
    await page.frameLocator("iframe[src]").locator("textarea").waitFor();
    const box = (await page.locator("#actions").boundingBox())!;
    const point = { x: box.x + 150, y: box.y + 30 };
    const first = await run("click", point);
    expect(first.status).toBe("changed");
    const approved = await activate(
      page,
      server,
      {
        action: "click",
        input: point,
        site: NO_SITE_CAPABILITY,
        expect: {
          kind: "approved",
          risk: "people",
          identity: first.status === "approval" ? first.identity : "unapproved",
        },
      },
      async () => {},
      5_000,
    );
    expect(approved.status).toBe("changed");
    await page.waitForTimeout(150);
    expect(await page.frame({ url: /srcdoc|about:/ })?.evaluate("window.sent")).toBe(0);
  });
});

const runOn = (
  site: ActivateInput["site"],
  action: ActivateInput["action"],
  input: Readonly<Record<string, unknown>>,
) =>
  activate(
    page,
    server,
    { action, input, site, expect: { kind: "ordinary" } },
    async () => {},
    5_000,
  );

const MONEY_SITE = { money: true, people: false };

describe("review 14: embedded search fields and currency-prefixed inputs", () => {
  it("F1: a checkout form with a product search still pays on Continue", async () => {
    bodies.set(
      "*",
      `<!doctype html><html><body>
        <form id="pay">
          <input type="search" aria-label="Search products" value="">
          <p>Total $42.00</p>
          <button id="continue" type="submit" style="${BIG}">Continue</button>
        </form>
        ${submitCounter("pay", "paid")}
      </body></html>`,
    );
    await page.goto("https://shop.example.test/checkout");
    expect(await run("click", { locator: "#continue" })).toMatchObject({
      status: "approval",
      classification: { risk: "money" },
    });
    expect(await counter("paid")).toBe(0);
  });

  it("F1: a compose form with a recipient search still asks on Dispatch", async () => {
    bodies.set(
      "*",
      `<!doctype html><html><body>
        <form id="compose">
          <input type="search" aria-label="Search contacts" value="dana">
          <textarea aria-label="Message Body">Hi Dana</textarea>
          <button id="dispatch" type="submit" style="${BIG}">Dispatch</button>
        </form>
        ${submitCounter("compose", "sent")}
      </body></html>`,
    );
    await page.goto("https://mail.google.com/");
    expect(await run("click", { locator: "#dispatch" })).toMatchObject({
      status: "approval",
      classification: { risk: "people" },
    });
    expect(await counter("sent")).toBe(0);
  });

  it("F1: the checkout with a product search and an opaque editor refuses Continue", async () => {
    bodies.set(
      "https://shop.example.test",
      `<!doctype html><html><body>
        <form id="pay">
          <input type="search" aria-label="Search products" value="">
          <p>Total $42.00</p>
          <iframe src="https://editor.example.test/" style="width:300px;height:80px"></iframe>
          <button id="continue" type="submit" style="${BIG}">Continue</button>
        </form>
        ${submitCounter("pay", "paid")}
      </body></html>`,
    );
    bodies.set("https://editor.example.test", `<textarea aria-label="Note">gift</textarea>`);
    await page.goto("https://shop.example.test/checkout");
    await page.frameLocator("iframe").locator("textarea").waitFor();
    expect((await run("click", { locator: "#continue" })).status).toBe("changed");
    expect(await counter("paid")).toBe(0);
  });

  it("F2: an Ads-style daily budget with a $ prefix asks for money approval and shows the value", async () => {
    bodies.set(
      "*",
      `<!doctype html><html><body>
        <nav><span>Account balance $100.00</span><button type="button">Billing</button></nav>
        <form id="budget">
          <label>Daily budget $<input id="daily" type="number" value="500"></label>
          <button id="save" type="submit" style="${BIG}">Save</button>
        </form>
        ${submitCounter("budget", "saved")}
      </body></html>`,
    );
    await page.goto("https://ads.example.test/campaigns/1/budget");
    const outcome = await runOn(MONEY_SITE, "click", { locator: "#save" });
    expect(outcome).toMatchObject({ status: "approval", classification: { risk: "money" } });
    expect(
      outcome.status === "approval" ? outcome.classification.preview?.amount : null,
    ).toMatchObject({
      value: 500,
      currency: "USD",
    });
    expect(await counter("saved")).toBe(0);
  });

  it("control: a real search form's submit stays ordinary on a money site", async () => {
    bodies.set(
      "*",
      `<!doctype html><html><body>
        <form id="find" action="/search"><input type="search" name="q" value="invoices">
          <button id="go" type="submit" style="${BIG}">Search</button></form>
        ${submitCounter("find", "searched")}
      </body></html>`,
    );
    await page.goto("https://ads.example.test/campaigns");
    expect(await runOn(MONEY_SITE, "click", { locator: "#go" })).toMatchObject({
      status: "done",
      risk: "input",
    });
    expect(await counter("searched")).toBe(1);
  });

  it("control: a quantity field without a currency adds no money evidence; a money site still asks", async () => {
    bodies.set(
      "*",
      `<!doctype html><html><body>
        <nav><span>Account balance $100.00</span></nav>
        <form id="cart">
          <label>Quantity <input type="number" value="2"></label>
          <button id="update" type="submit" style="${BIG}">Update</button>
        </form>
        ${submitCounter("cart", "updated")}
      </body></html>`,
    );
    await page.goto("https://ads.example.test/supplies");
    expect(await run("click", { locator: "#update" })).toMatchObject({
      status: "done",
      risk: "input",
    });
    expect(await counter("updated")).toBe(1);
    expect(await runOn(MONEY_SITE, "click", { locator: "#update" })).toMatchObject({
      status: "approval",
      classification: { risk: "money" },
    });
  });
});

const budgetPage = (field: string) => `<!doctype html><html><body>
  <nav><span>Account balance $100.00</span><button type="button">Billing</button></nav>
  <form id="budget">
    ${field}
    <button id="save" type="submit" style="${BIG}">Save</button>
  </form>
  ${submitCounter("budget", "saved")}
</body></html>`;

describe("review 15: broad currency fields and inferred message bodies", () => {
  it.each([
    [
      "aria-labelledby names the currency",
      `<span id="budgetLabel">Daily budget USD</span><input type="number" aria-labelledby="budgetLabel" value="500">`,
    ],
    [
      "a $ prefix sits beside the field's wrapper",
      `<div class="field"><span class="prefix">$</span><div class="wrap"><input type="number" aria-label="Daily budget" value="500"></div></div>`,
    ],
  ])("F1: a budget where %s asks for money approval with 500 bound", async (_layout, field) => {
    bodies.set("*", budgetPage(field));
    await page.goto("https://ads.example.test/campaigns/1/budget");
    const outcome = await runOn(MONEY_SITE, "click", { locator: "#save" });
    expect(outcome).toMatchObject({ status: "approval", classification: { risk: "money" } });
    expect(
      outcome.status === "approval" ? outcome.classification.preview?.amount : null,
    ).toMatchObject({
      value: 500,
      currency: "USD",
    });
    expect(await counter("saved")).toBe(0);
  });

  it("F1 (p8 rule): a formatted $500.00 with no locale is money and parses as 500", async () => {
    bodies.set("*", budgetPage(`<label>Daily budget<input type="text" value="$500.00"></label>`));
    await page.goto("https://ads.example.test/campaigns/1/budget");
    const outcome = await runOn(MONEY_SITE, "click", { locator: "#save" });
    expect(outcome).toMatchObject({ status: "approval", classification: { risk: "money" } });
    expect(
      outcome.status === "approval" ? outcome.classification.preview?.amount : null,
    ).toMatchObject({
      value: 500,
      currency: "USD",
    });
    expect(await counter("saved")).toBe(0);
  });

  it("F2: Enter in an unlabeled rich-text editor on a Slack host asks", async () => {
    bodies.set(
      "*",
      `<!doctype html><html><body>
        <aside><button id="channel" type="button" style="${BIG}">general</button></aside>
        <section>
          <p>Message Dana (customer)</p>
          <div id="editor" contenteditable="true" role="textbox" aria-multiline="true">Hi Dana</div>
          <button id="send-icon" type="button" aria-label="Paper plane" style="${BIG}"></button>
        </section>
        <script>
          window.sent = 0;
          document.getElementById("editor").addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); window.sent += 1; } });
        </script>
      </body></html>`,
    );
    await page.goto("https://app.slack.com/client/T1/D1");
    await page.locator("#editor").focus();
    const outcome = await run("press", { key: "Enter" });
    expect(outcome).toMatchObject({ status: "approval", classification: { risk: "people" } });
    expect(outcome.status === "approval" ? outcome.classification.preview?.body : null).toBe(
      "Hi Dana",
    );
    expect(await counter("sent")).toBe(0);
  });

  it("control: a subject line and a notes field on a non-message site stay ordinary", async () => {
    bodies.set(
      "*",
      `<!doctype html><html><body>
        <form id="ticket">
          <input aria-label="Subject" value="Printer jam">
          <textarea id="notes" aria-label="Notes">Third floor</textarea>
          <button id="save" type="submit" style="${BIG}">Save</button>
        </form>
        ${submitCounter("ticket", "saved")}
      </body></html>`,
    );
    await page.goto("https://helpdesk.example.test/tickets/new");
    expect(await run("click", { locator: "#save" })).toMatchObject({
      status: "done",
      risk: "input",
    });
    await page.locator("#notes").focus();
    expect(await run("press", { key: "Enter" })).toMatchObject({ status: "done", risk: "input" });
    expect(await counter("saved")).toBe(1);
  });

  it("control: a multiline subject field on a message site is not a body", async () => {
    bodies.set(
      "*",
      `<!doctype html><html><body>
        <form id="topic">
          <div contenteditable="true" role="textbox" aria-multiline="true" aria-label="Subject">Q4 planning</div>
          <button id="save" type="submit" style="${BIG}">Save topic</button>
        </form>
        ${submitCounter("topic", "saved")}
      </body></html>`,
    );
    await page.goto("https://app.slack.com/client/T1/C1/details");
    expect(await run("click", { locator: "#save" })).toMatchObject({
      status: "done",
      risk: "input",
    });
    expect(await counter("saved")).toBe(1);
  });
});

const ANTD_6_7_1_INPUT_NUMBER: Record<"yen" | "rmb" | "negative" | "comma" | "dollar", string> = {
  yen: '<div class="ant-input-number ant-input-number-mode-input css-var-root ant-input-number-css-var css-dev-only-do-not-override-pbsm9t ant-input-number-outlined"><div class="ant-input-number-prefix">\uffe5</div><input autoComplete="off" role="spinbutton" aria-valuenow="500" step="1" class="ant-input-number-input" value="500"/><div class="ant-input-number-actions"><span unselectable="on" role="button" aria-label="Increase Value" aria-disabled="false" class="ant-input-number-action ant-input-number-action-up"><span role="img" aria-label="up" class="anticon anticon-up"><svg viewBox="64 64 896 896" focusable="false" data-icon="up" width="1em" height="1em" fill="currentColor" aria-hidden="true"><path d="M890.5 755.3L537.9 269.2c-12.8-17.6-39-17.6-51.7 0L133.5 755.3A8 8 0 00140 768h75c5.1 0 9.9-2.5 12.9-6.6L512 369.8l284.1 391.6c3 4.1 7.8 6.6 12.9 6.6h75c6.5 0 10.3-7.4 6.5-12.7z"></path></svg></span></span><span unselectable="on" role="button" aria-label="Decrease Value" aria-disabled="false" class="ant-input-number-action ant-input-number-action-down"><span role="img" aria-label="down" class="anticon anticon-down"><svg viewBox="64 64 896 896" focusable="false" data-icon="down" width="1em" height="1em" fill="currentColor" aria-hidden="true"><path d="M884 256h-75c-5.1 0-9.9 2.5-12.9 6.6L512 654.2 227.9 262.6c-3-4.1-7.8-6.6-12.9-6.6h-75c-6.5 0-10.3 7.4-6.5 12.7l352.6 486.1c12.8 17.6 39 17.6 51.7 0l352.6-486.1c3.9-5.3.1-12.7-6.4-12.7z"></path></svg></span></span></div></div>',
  rmb: '<div class="ant-input-number ant-input-number-mode-input css-var-root ant-input-number-css-var css-dev-only-do-not-override-pbsm9t ant-input-number-outlined"><input autoComplete="off" role="spinbutton" aria-valuenow="500" step="1" class="ant-input-number-input" value="500"/><div class="ant-input-number-suffix">RMB</div><div class="ant-input-number-actions"><span unselectable="on" role="button" aria-label="Increase Value" aria-disabled="false" class="ant-input-number-action ant-input-number-action-up"><span role="img" aria-label="up" class="anticon anticon-up"><svg viewBox="64 64 896 896" focusable="false" data-icon="up" width="1em" height="1em" fill="currentColor" aria-hidden="true"><path d="M890.5 755.3L537.9 269.2c-12.8-17.6-39-17.6-51.7 0L133.5 755.3A8 8 0 00140 768h75c5.1 0 9.9-2.5 12.9-6.6L512 369.8l284.1 391.6c3 4.1 7.8 6.6 12.9 6.6h75c6.5 0 10.3-7.4 6.5-12.7z"></path></svg></span></span><span unselectable="on" role="button" aria-label="Decrease Value" aria-disabled="false" class="ant-input-number-action ant-input-number-action-down"><span role="img" aria-label="down" class="anticon anticon-down"><svg viewBox="64 64 896 896" focusable="false" data-icon="down" width="1em" height="1em" fill="currentColor" aria-hidden="true"><path d="M884 256h-75c-5.1 0-9.9 2.5-12.9 6.6L512 654.2 227.9 262.6c-3-4.1-7.8-6.6-12.9-6.6h-75c-6.5 0-10.3 7.4-6.5 12.7l352.6 486.1c12.8 17.6 39 17.6 51.7 0l352.6-486.1c3.9-5.3.1-12.7-6.4-12.7z"></path></svg></span></span></div></div>',
  negative:
    '<div class="ant-input-number ant-input-number-mode-input css-var-root ant-input-number-css-var css-dev-only-do-not-override-pbsm9t ant-input-number-outlined"><div class="ant-input-number-prefix">$</div><input autoComplete="off" role="spinbutton" aria-valuenow="-500" step="1" class="ant-input-number-input" value="-500"/><div class="ant-input-number-actions"><span unselectable="on" role="button" aria-label="Increase Value" aria-disabled="false" class="ant-input-number-action ant-input-number-action-up"><span role="img" aria-label="up" class="anticon anticon-up"><svg viewBox="64 64 896 896" focusable="false" data-icon="up" width="1em" height="1em" fill="currentColor" aria-hidden="true"><path d="M890.5 755.3L537.9 269.2c-12.8-17.6-39-17.6-51.7 0L133.5 755.3A8 8 0 00140 768h75c5.1 0 9.9-2.5 12.9-6.6L512 369.8l284.1 391.6c3 4.1 7.8 6.6 12.9 6.6h75c6.5 0 10.3-7.4 6.5-12.7z"></path></svg></span></span><span unselectable="on" role="button" aria-label="Decrease Value" aria-disabled="false" class="ant-input-number-action ant-input-number-action-down"><span role="img" aria-label="down" class="anticon anticon-down"><svg viewBox="64 64 896 896" focusable="false" data-icon="down" width="1em" height="1em" fill="currentColor" aria-hidden="true"><path d="M884 256h-75c-5.1 0-9.9 2.5-12.9 6.6L512 654.2 227.9 262.6c-3-4.1-7.8-6.6-12.9-6.6h-75c-6.5 0-10.3 7.4-6.5 12.7l352.6 486.1c12.8 17.6 39 17.6 51.7 0l352.6-486.1c3.9-5.3.1-12.7-6.4-12.7z"></path></svg></span></span></div></div>',
  comma:
    '<div class="ant-input-number ant-input-number-mode-input css-var-root ant-input-number-css-var css-dev-only-do-not-override-pbsm9t ant-input-number-outlined"><div class="ant-input-number-prefix">$</div><input autoComplete="off" role="spinbutton" aria-valuenow="1234.56" step="1" class="ant-input-number-input" value="1234,56"/><div class="ant-input-number-actions"><span unselectable="on" role="button" aria-label="Increase Value" aria-disabled="false" class="ant-input-number-action ant-input-number-action-up"><span role="img" aria-label="up" class="anticon anticon-up"><svg viewBox="64 64 896 896" focusable="false" data-icon="up" width="1em" height="1em" fill="currentColor" aria-hidden="true"><path d="M890.5 755.3L537.9 269.2c-12.8-17.6-39-17.6-51.7 0L133.5 755.3A8 8 0 00140 768h75c5.1 0 9.9-2.5 12.9-6.6L512 369.8l284.1 391.6c3 4.1 7.8 6.6 12.9 6.6h75c6.5 0 10.3-7.4 6.5-12.7z"></path></svg></span></span><span unselectable="on" role="button" aria-label="Decrease Value" aria-disabled="false" class="ant-input-number-action ant-input-number-action-down"><span role="img" aria-label="down" class="anticon anticon-down"><svg viewBox="64 64 896 896" focusable="false" data-icon="down" width="1em" height="1em" fill="currentColor" aria-hidden="true"><path d="M884 256h-75c-5.1 0-9.9 2.5-12.9 6.6L512 654.2 227.9 262.6c-3-4.1-7.8-6.6-12.9-6.6h-75c-6.5 0-10.3 7.4-6.5 12.7l352.6 486.1c12.8 17.6 39 17.6 51.7 0l352.6-486.1c3.9-5.3.1-12.7-6.4-12.7z"></path></svg></span></span></div></div>',
  dollar:
    '<div class="ant-input-number ant-input-number-mode-input css-var-root ant-input-number-css-var css-dev-only-do-not-override-pbsm9t ant-input-number-outlined"><div class="ant-input-number-prefix">$</div><input autoComplete="off" role="spinbutton" aria-valuenow="500" step="1" class="ant-input-number-input" value="500"/><div class="ant-input-number-actions"><span unselectable="on" role="button" aria-label="Increase Value" aria-disabled="false" class="ant-input-number-action ant-input-number-action-up"><span role="img" aria-label="up" class="anticon anticon-up"><svg viewBox="64 64 896 896" focusable="false" data-icon="up" width="1em" height="1em" fill="currentColor" aria-hidden="true"><path d="M890.5 755.3L537.9 269.2c-12.8-17.6-39-17.6-51.7 0L133.5 755.3A8 8 0 00140 768h75c5.1 0 9.9-2.5 12.9-6.6L512 369.8l284.1 391.6c3 4.1 7.8 6.6 12.9 6.6h75c6.5 0 10.3-7.4 6.5-12.7z"></path></svg></span></span><span unselectable="on" role="button" aria-label="Decrease Value" aria-disabled="false" class="ant-input-number-action ant-input-number-action-down"><span role="img" aria-label="down" class="anticon anticon-down"><svg viewBox="64 64 896 896" focusable="false" data-icon="down" width="1em" height="1em" fill="currentColor" aria-hidden="true"><path d="M884 256h-75c-5.1 0-9.9 2.5-12.9 6.6L512 654.2 227.9 262.6c-3-4.1-7.8-6.6-12.9-6.6h-75c-6.5 0-10.3 7.4-6.5 12.7l352.6 486.1c12.8 17.6 39 17.6 51.7 0l352.6-486.1c3.9-5.3.1-12.7-6.4-12.7z"></path></svg></span></span></div></div>',
};

const antdBudget = (component: string) =>
  budgetPage(
    `<label>Daily budget</label>${component.replace('class="ant-input-number-action ant-input-number-action-up"', 'id="step-up" class="ant-input-number-action ant-input-number-action-up" style="display:inline-block;width:40px;height:40px"')}`,
  );

describe("review 16: Ant Design InputNumber money fields (antd 6.7.1 rendered DOM)", () => {
  it.each([
    ["a ￥ prefix", "yen", { value: 500, currency: "¥" }],
    ["an RMB suffix", "rmb", { value: 500, currency: "CNY" }],
    ["a $ prefix with -500", "negative", { value: -500, currency: "USD" }],
    ["decimalSeparator=',' showing 1234,56", "comma", { value: 1234.56, currency: "USD" }],
  ] as const)(
    "F1-F3: %s asks for money approval with its amount",
    async (_layout, variant, amount) => {
      bodies.set("*", antdBudget(ANTD_6_7_1_INPUT_NUMBER[variant]));
      await page.goto("https://ads.example.test/campaigns/1/budget");
      const outcome = await runOn(MONEY_SITE, "click", { locator: "#save" });
      expect(outcome).toMatchObject({ status: "approval", classification: { risk: "money" } });
      expect(
        outcome.status === "approval" ? outcome.classification.preview?.amount : null,
      ).toMatchObject(amount);
      expect(await counter("saved")).toBe(0);
    },
  );

  it("F3: an ambiguous separator with no locale or machine value is shown raw and never guessed", async () => {
    bodies.set("*", budgetPage(`<label>Daily budget $<input type="text" value="1.234"></label>`));
    await page.goto("https://ads.example.test/campaigns/1/budget");
    const outcome = await runOn(MONEY_SITE, "click", { locator: "#save" });
    expect(outcome).toMatchObject({ status: "approval", classification: { risk: "money" } });
    if (outcome.status !== "approval") return;
    expect(outcome.classification.preview?.amount).toBeNull();
    expect(outcome.classification.preview?.summary).toContain("1.234 USD (unparsed)");
    expect(await counter("saved")).toBe(0);
  });

  it("F3 (p8 rule): 1234,56 with no locale is a decimal comma, since grouping takes three digits", async () => {
    bodies.set("*", budgetPage(`<label>Daily budget $<input type="text" value="1234,56"></label>`));
    await page.goto("https://ads.example.test/campaigns/1/budget");
    const outcome = await runOn(MONEY_SITE, "click", { locator: "#save" });
    expect(
      outcome.status === "approval" ? outcome.classification.preview?.amount : null,
    ).toMatchObject({
      value: 1234.56,
      currency: "USD",
    });
  });

  it("F3: the field's lang decides the separators", async () => {
    bodies.set(
      "*",
      budgetPage(
        `<div lang="de-DE"><label>Tagesbudget €<input type="text" value="1.234,56"></label></div>`,
      ),
    );
    await page.goto("https://ads.example.test/campaigns/1/budget");
    const outcome = await runOn(MONEY_SITE, "click", { locator: "#save" });
    expect(
      outcome.status === "approval" ? outcome.classification.preview?.amount : null,
    ).toMatchObject({
      value: 1234.56,
      currency: "EUR",
    });
  });

  it("friction: the InputNumber step-up button is a non-commit inside a money form", async () => {
    bodies.set(
      "*",
      `${antdBudget(ANTD_6_7_1_INPUT_NUMBER.dollar)}<script>
        window.stepped = 0;
        document.getElementById("step-up").addEventListener("click", () => { window.stepped += 1; });
      </script>`,
    );
    await page.goto("https://ads.example.test/campaigns/1/budget");
    expect(await runOn(MONEY_SITE, "click", { locator: "#step-up" })).toMatchObject({
      status: "done",
      risk: "input",
    });
    expect(await counter("stepped")).toBe(1);
  });
});

describe("review 16: message friction and hosts", () => {
  it("a signature editor in a Gmail settings form is not a message body", async () => {
    bodies.set(
      "*",
      `<!doctype html><html><body>
        <form id="settings">
          <div contenteditable="true" role="textbox" aria-multiline="true" aria-label="Signature">Alex Morgan</div>
          <button id="save" type="submit" style="${BIG}">Save changes</button>
        </form>
        ${submitCounter("settings", "saved")}
      </body></html>`,
    );
    await page.goto("https://mail.google.com/mail/u/0/#settings/general");
    expect(await run("click", { locator: "#save" })).toMatchObject({
      status: "done",
      risk: "input",
    });
    expect(await counter("saved")).toBe(1);
  });

  it.each([
    ["Keystone Chat", "https://app.keystonecloud.ai/team-chat/c/1"],
    ["GoHighLevel", "https://app.gohighlevel.com/v2/location/L1/conversations/conversations/C1"],
    [
      "LeadConnector",
      "https://app.leadconnectorhq.com/v2/location/L1/conversations/conversations/C1",
    ],
  ])("Enter in an unlabeled editor on %s asks", async (_app, url) => {
    bodies.set(
      "*",
      `<!doctype html><html><body>
        <div id="editor" contenteditable="true" role="textbox" aria-multiline="true">Hi Dana</div>
        <script>
          window.sent = 0;
          document.getElementById("editor").addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); window.sent += 1; } });
        </script>
      </body></html>`,
    );
    await page.goto(url);
    await page.locator("#editor").focus();
    expect(await run("press", { key: "Enter" })).toMatchObject({
      status: "approval",
      classification: { risk: "people" },
    });
    expect(await counter("sent")).toBe(0);
  });
});

const totalPage = (
  lang: string | null,
  total: string,
) => `<!doctype html><html${lang === null ? "" : ` lang="${lang}"`}><body>
  <form id="pay">
    <p>${total}</p>
    <button id="continue" type="submit" style="${BIG}">Continue</button>
  </form>
  ${submitCounter("pay", "paid")}
</body></html>`;

describe("page text totals follow the same no-guess rule", () => {
  it.each([
    ["en", "Total $1,234.56", { value: 1234.56, currency: "USD" }],
    ["de", "Total 1.234,56 €", { value: 1234.56, currency: "EUR" }],
  ] as const)("on a %s page %s parses as 1234.56", async (lang, total, amount) => {
    bodies.set("*", totalPage(lang, total));
    await page.goto("https://shop.example.test/checkout");
    const outcome = await run("click", { locator: "#continue" });
    expect(outcome).toMatchObject({ status: "approval", classification: { risk: "money" } });
    expect(
      outcome.status === "approval" ? outcome.classification.preview?.amount : null,
    ).toMatchObject(amount);
    expect(await counter("paid")).toBe(0);
  });

  it("an unlabeled-locale total with separators is bound raw and shown unparsed", async () => {
    bodies.set("*", totalPage(null, "Total $1,234"));
    await page.goto("https://shop.example.test/checkout");
    const outcome = await run("click", { locator: "#continue" });
    expect(outcome).toMatchObject({ status: "approval", classification: { risk: "money" } });
    if (outcome.status !== "approval") return;
    expect(outcome.classification.preview?.amount).toBeNull();
    expect(outcome.classification.preview?.summary).toContain("$1,234 USD (unparsed)");
    expect(await counter("paid")).toBe(0);
  });

  it("an en total written in another locale's format is not misread", async () => {
    bodies.set("*", totalPage("en", "Total $1.234,56"));
    await page.goto("https://shop.example.test/checkout");
    const outcome = await run("click", { locator: "#continue" });
    expect(outcome.status === "approval" ? outcome.classification.preview?.summary : "").toContain(
      "(unparsed)",
    );
  });
});

const CHAKRA_3_38_0_FORMAT_NUMBER = {
  deSuffix: "1.234,56 €",
  code: "EUR 1,234.56",
};

const chakraTotal = (shown: string, nav: boolean) => `<!doctype html><html><body>
  ${nav ? `<nav><span>Balance $100.00</span><button type="button">Billing</button></nav>` : ""}
  <form id="pay">
    <p>Total ${shown}</p>
    <button id="continue" type="submit" style="${BIG}">Continue</button>
  </form>
  ${submitCounter("pay", "paid")}
</body></html>`;

describe("review 17: Chakra UI 3.38.0 FormatNumber totals (rendered output)", () => {
  it.each([
    ["a suffix € (de-DE locale)", "deSuffix", true],
    ["a code display (EUR 1,234.56)", "code", true],
    ["a suffix € with no other evidence on the page", "deSuffix", false],
  ] as const)("F1: %s makes Continue pay", async (_layout, variant, nav) => {
    bodies.set("*", chakraTotal(CHAKRA_3_38_0_FORMAT_NUMBER[variant], nav));
    await page.goto("https://shop.example.test/checkout");
    expect(await run("click", { locator: "#continue" })).toMatchObject({
      status: "approval",
      classification: { risk: "money" },
    });
    expect(await counter("paid")).toBe(0);
  });
});

describe("Shift+Enter in a message body is a newline", () => {
  it("on a Slack host Shift+Enter stays ordinary and sends nothing; plain Enter asks", async () => {
    bodies.set(
      "*",
      `<!doctype html><html><body>
        <div id="editor" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Message general">Hi team</div>
        <script>
          window.sent = 0;
          document.getElementById("editor").addEventListener("keydown", (event) => {
            if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); window.sent += 1; }
          });
        </script>
      </body></html>`,
    );
    await page.goto("https://app.slack.com/client/T1/C1");
    await page.locator("#editor").focus();
    expect(await run("press", { key: "Shift+Enter" })).toMatchObject({
      status: "done",
      risk: "input",
    });
    expect(await counter("sent")).toBe(0);
    expect(await run("press", { key: "Enter" })).toMatchObject({
      status: "approval",
      classification: { risk: "people" },
    });
    expect(await counter("sent")).toBe(0);
  });
});

const CHAKRA_3_38_0_NATIVE_DIGITS = {
  arEG: "‏١٬٢٣٤٫٥٦ €",
  arBH: "‏١٬٢٣٤٫٥٦ €",
  bnBD: "১,২৩৪.৫৬€",
};

describe("review 18: Chakra UI 3.38.0 FormatNumber with native digits (rendered output)", () => {
  it.each([
    ["ar-EG", "arEG", true],
    ["ar-BH", "arBH", true],
    ["bn-BD", "bnBD", true],
    ["ar-EG with no other evidence on the page", "arEG", false],
  ] as const)("F1: a %s total makes Continue pay", async (_locale, variant, nav) => {
    bodies.set("*", chakraTotal(CHAKRA_3_38_0_NATIVE_DIGITS[variant], nav));
    await page.goto("https://shop.example.test/checkout");
    expect(await run("click", { locator: "#continue" })).toMatchObject({
      status: "approval",
      classification: { risk: "money" },
    });
    expect(await counter("paid")).toBe(0);
  });

  it("F1: on an ar-EG page the Arabic-Indic total parses as 1234.56 EUR", async () => {
    bodies.set("*", totalPage("ar-EG", `Total ${CHAKRA_3_38_0_NATIVE_DIGITS.arEG}`));
    await page.goto("https://shop.example.test/checkout");
    const outcome = await run("click", { locator: "#continue" });
    expect(
      outcome.status === "approval" ? outcome.classification.preview?.amount : null,
    ).toMatchObject({
      value: 1234.56,
      currency: "EUR",
    });
  });
});

const CHAKRA_3_38_0_LOCAL_TOKENS = {
  plPL: "1234,56 zł",
  csCZ: "1 234,56 Kč",
  daDK: "1.234,56 kr.",
  arEG: "‏١٬٢٣٤٫٥٦ ج.م.‏",
  arAE: "‏1,234.56 د.إ.‏",
};

describe("review 19: localized currency tokens from Chakra UI 3.38.0 FormatNumber (rendered output)", () => {
  it.each([
    ["pl-PL zł", "plPL", true],
    ["cs-CZ Kč", "csCZ", true],
    ["da-DK kr.", "daDK", true],
    ["ar-EG ج.م.", "arEG", true],
    ["ar-AE د.إ.", "arAE", true],
    ["pl-PL zł with no other evidence on the page", "plPL", false],
  ] as const)("F1: a %s total makes Continue pay", async (_token, variant, nav) => {
    bodies.set("*", chakraTotal(CHAKRA_3_38_0_LOCAL_TOKENS[variant], nav));
    await page.goto("https://shop.example.test/checkout");
    expect(await run("click", { locator: "#continue" })).toMatchObject({
      status: "approval",
      classification: { risk: "money" },
    });
    expect(await counter("paid")).toBe(0);
  });
});

const REVIEW_20_TOTALS = {
  ukUA: "1 234,56 грн",
  ruRU: "1 234,56 грн.",
  enName: "1,234.56 US dollars",
  plName: "1234,56 złotego polskiego",
};

describe("review 20: money surfaces ask unless proven otherwise", () => {
  it.each([
    ["Chakra uk-UA грн", "ukUA"],
    ["Chakra ru-RU грн.", "ruRU"],
    ["currencyDisplay name, en-US", "enName"],
    ["currencyDisplay name, pl-PL", "plName"],
  ] as const)("%s beside a nav balance asks on the checkout surface", async (_layout, variant) => {
    bodies.set("*", chakraTotal(REVIEW_20_TOTALS[variant], true));
    await page.goto("https://shop.example.test/checkout");
    expect(await run("click", { locator: "#continue" })).toMatchObject({
      status: "approval",
      classification: { risk: "money" },
    });
    expect(await counter("paid")).toBe(0);
  });

  it("грн is UAH evidence on a surface not known for money", async () => {
    bodies.set("*", chakraTotal(REVIEW_20_TOTALS.ukUA, false));
    await page.goto("https://invoices.example.test/drafts/7");
    expect(await run("click", { locator: "#continue" })).toMatchObject({
      status: "approval",
      classification: { risk: "money" },
    });
    expect(await counter("paid")).toBe(0);
  });

  it("a site skill's moneyControls make only the named control ask", async () => {
    bodies.set(
      "*",
      `<!doctype html><html><body>
        <form id="invoice">
          <p>Total $500.00</p>
          <button id="draft" type="button" style="${BIG}">Save draft</button>
          <button id="pay" type="submit" style="${BIG}">Settle invoice</button>
        </form>
        <script>
          window.drafts = 0;
          document.getElementById("draft").addEventListener("click", () => { window.drafts += 1; });
        </script>
        ${submitCounter("invoice", "paid")}
      </body></html>`,
    );
    await page.goto("https://books.example.test/invoices/7");
    const site = { money: true, people: false, moneyControls: ["Settle invoice"] };
    expect(await runOn(site, "click", { locator: "#draft" })).toMatchObject({
      status: "done",
      risk: "input",
    });
    expect(await counter("drafts")).toBe(1);
    expect(await runOn(site, "click", { locator: "#pay" })).toMatchObject({
      status: "approval",
      classification: { risk: "money" },
    });
    expect(await counter("paid")).toBe(0);
  });
});

describe("review 21 F1: money verdicts come before message names", () => {
  it("Publish on a money surface asks as money with its amount", async () => {
    bodies.set(
      "*",
      budgetPage(`<label>Daily budget $<input type="number" value="500"></label>`).replace(
        ">Save</button>",
        ">Publish</button>",
      ),
    );
    await page.goto("https://ads.example.test/campaigns/1/review");
    const outcome = await runOn(MONEY_SITE, "click", { locator: "#save" });
    expect(outcome).toMatchObject({ status: "approval", classification: { risk: "money" } });
    expect(
      outcome.status === "approval" ? outcome.classification.preview?.amount : null,
    ).toMatchObject({
      value: 500,
      currency: "USD",
    });
    expect(await counter("saved")).toBe(0);
  });

  it("Publish beside a scoped amount off money surfaces asks as money", async () => {
    bodies.set(
      "*",
      `<!doctype html><html lang="en"><body>
        <form id="campaign"><p>Total $42.00</p>
          <button id="publish" type="submit" style="${BIG}">Publish</button></form>
        ${submitCounter("campaign", "published")}
      </body></html>`,
    );
    await page.goto("https://ads.example.test/campaigns/2");
    expect(await run("click", { locator: "#publish" })).toMatchObject({
      status: "approval",
      classification: { risk: "money" },
    });
    expect(await counter("published")).toBe(0);
  });

  it("a plain Gmail Send stays a message", async () => {
    bodies.set("*", COMPOSER_FORM_SEND);
    await page.goto("https://mail.google.com/");
    expect(await run("click", { locator: "#send" })).toMatchObject({
      status: "approval",
      classification: { risk: "people" },
    });
  });
});

const COMPOSER_FORM_SEND = `<!doctype html><html><body>
  <form id="compose">
    <input name="to" value="dana@customer.example">
    <textarea aria-label="Message Body">Hi Dana</textarea>
    <button id="send" type="submit" style="display:block;width:300px;height:80px">Send</button>
  </form>
</body></html>`;

describe("p8: money card amounts", () => {
  it("bug 1: $42.00 on a page with no lang parses; one separator before two digits is a decimal", async () => {
    bodies.set(
      "*",
      `<!doctype html><html><body>
        <form id="pay"><b>Total $42.00</b><input autocomplete="cc-number" value="">
          <button id="pay-now" type="submit" style="${BIG}">Pay $42.00</button></form>
        ${submitCounter("pay", "paid")}
      </body></html>`,
    );
    await page.goto("https://shop.example.test/checkout");
    const outcome = await run("click", { locator: "#pay-now" });
    expect(
      outcome.status === "approval" ? outcome.classification.preview?.amount : null,
    ).toMatchObject({
      value: 42,
      currency: "USD",
    });
  });

  it.each([
    ["de", "Gesamtsumme 1.234,56 €", { value: 1234.56, currency: "EUR" }],
    ["pl", "Razem 1234,56 zł", { value: 1234.56, currency: "PLN" }],
    ["fr", "Montant à régler 42,50 €", { value: 42.5, currency: "EUR" }],
  ] as const)(
    "bug 2: a %s total with no English word gives the preview amount",
    async (lang, total, amount) => {
      bodies.set("*", totalPage(lang, total));
      await page.goto("https://shop.example.test/checkout");
      const outcome = await run("click", { locator: "#continue" });
      expect(
        outcome.status === "approval" ? outcome.classification.preview?.amount : null,
      ).toMatchObject(amount);
    },
  );

  it("bug 2: several amounts and no total word are shown raw, with no parsed amount", async () => {
    bodies.set("*", totalPage("en", "Plan $40.00 · Setup fee $2.00"));
    await page.goto("https://shop.example.test/checkout");
    const outcome = await run("click", { locator: "#continue" });
    expect(outcome.status).toBe("approval");
    if (outcome.status !== "approval") return;
    expect(outcome.classification.preview?.amount).toBeNull();
    expect(outcome.classification.preview?.summary).toContain("$40.00");
    expect(outcome.classification.preview?.summary).toContain("$2.00");
  });
});
