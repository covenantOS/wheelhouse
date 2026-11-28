import { ACTIVATION_GUARD_WORLD, EARLY_ACTIVATION_GUARD_SOURCE } from "@t3tools/contracts";
import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { activate, type ActivateInput } from "./activation.ts";
import { NO_SITE_CAPABILITY } from "./pageCommit.ts";

let browser: Browser;
let page: Page;
let desktop: CDPSession;
let server: CDPSession;
let body = "";

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});

afterAll(async () => {
  await browser?.close();
});

beforeEach(async () => {
  if (page !== undefined && !page.isClosed()) await page.close();
  page = await browser.newPage();
  await page.route("**/*", (route) =>
    new URL(route.request().url()).pathname.endsWith(".ico")
      ? route.fulfill({ status: 204, body: "" })
      : route.fulfill({ status: 200, contentType: "text/html", body }),
  );
  desktop = await page.context().newCDPSession(page);
  server = await page.context().newCDPSession(page);
  await desktop.send("Page.enable");
  await desktop.send("Page.addScriptToEvaluateOnNewDocument", {
    source: EARLY_ACTIVATION_GUARD_SOURCE,
    worldName: ACTIVATION_GUARD_WORLD,
  });
});

const run = (
  action: ActivateInput["action"],
  input: Readonly<Record<string, unknown>>,
  expect: ActivateInput["expect"] = { kind: "ordinary" },
  beforePress: () => Promise<void> = async () => {},
) =>
  activate(page, server, { action, input, site: NO_SITE_CAPABILITY, expect }, beforePress, 5_000);

const handlerRuns = async (name: string) => {
  await page.waitForTimeout(150);
  return page.evaluate(`window.${name}`);
};

const COMPOSER_FORM = (toField: string) => `<!doctype html><html><body>
  <form id="compose" action="/send">
    ${toField}
    <textarea aria-label="Message Body">Hi Dana, the invoice is attached.</textarea>
    <button type="submit">Dispatch</button>
  </form>
  <script>
    window.sent = 0;
    document.getElementById("compose").addEventListener("submit", (event) => { event.preventDefault(); window.sent += 1; });
  </script>
</body></html>`;

describe("review 6: commit regions hold on recognized message and money surfaces", () => {
  it("F1: Enter in a composer's To field asks for message approval and submits nothing", async () => {
    body = COMPOSER_FORM(`<input name="to" id="to" value="dana@customer.example">`);
    await page.goto("https://mail.google.com/");
    await page.locator("#to").focus();
    const outcome = await run("press", { key: "Enter" });
    expect(outcome).toMatchObject({ status: "approval", classification: { risk: "people" } });
    expect(await handlerRuns("sent")).toBe(0);
  });

  it("an agent picks a To suggestion by clicking its option: done, and nothing is submitted", async () => {
    body = COMPOSER_FORM(`<input name="to" id="to" role="combobox" aria-expanded="true"
        aria-controls="suggest" aria-activedescendant="dana" value="da">
      <ul role="listbox" id="suggest">
        <li role="option" id="dana" aria-selected="true" style="display:block;width:300px;height:40px">dana@customer.example</li>
      </ul>
      <script>
        document.getElementById("dana").addEventListener("click", (event) => {
          const to = document.getElementById("to");
          to.value = event.currentTarget.textContent;
          to.setAttribute("aria-expanded", "false");
          to.removeAttribute("aria-activedescendant");
          document.getElementById("suggest").remove();
        });
      </script>`);
    await page.goto("https://mail.google.com/");
    const outcome = await run("click", { locator: "#dana" });
    expect(outcome).toMatchObject({ status: "done", risk: "input" });
    expect(await page.locator("#to").inputValue()).toBe("dana@customer.example");
    expect(await handlerRuns("sent")).toBe(0);
  });

  it("a gesture whose first event is held back still reports changed and runs nothing", async () => {
    body = `<!doctype html><html><body>
      <button id="next" type="button" style="display:block;width:300px;height:120px">Next</button>
      <script>
        window.clicks = 0;
        document.getElementById("next").addEventListener("click", () => { window.clicks += 1; });
      </script>
    </body></html>`;
    await page.goto("https://docs.example.test/");
    const outcome = await run("click", { locator: "#next" }, { kind: "ordinary" }, async () => {
      await page.evaluate(`document.getElementById("next").textContent = "Delete"`);
    });
    expect(outcome.status).toBe("changed");
    expect(await handlerRuns("clicks")).toBe(0);
  });

  it("an approved message Enter the page reacted to on keydown still reports changed", async () => {
    body = `<!doctype html><html><body>
      <form id="compose" action="/send">
        <textarea id="body" aria-label="Message Body">Hi Dana</textarea>
        <button type="submit">Dispatch</button>
      </form>
      <script>
        window.sent = 0;
        document.getElementById("compose").addEventListener("submit", (event) => { event.preventDefault(); window.sent += 1; });
        document.getElementById("body").addEventListener("keydown", (event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          event.currentTarget.value += " (edited)";
        });
      </script>
    </body></html>`;
    await page.goto("https://mail.google.com/");
    await page.locator("#body").focus();
    const asked = await run("press", { key: "Enter" });
    expect(asked).toMatchObject({ status: "approval", classification: { risk: "people" } });
    if (asked.status !== "approval") return;
    const approved = await run(
      "press",
      { key: "Enter" },
      {
        kind: "approved",
        risk: "people",
        identity: asked.identity,
      },
    );
    expect(approved.status).toBe("changed");
    expect(await handlerRuns("sent")).toBe(0);
  });

  const totalBeside = (open: string, close: string) => `<!doctype html><html><body>
      <section>Old balance $1</section>
      ${open}<span>Total $42</span>
        <button id="continue" type="button" style="display:block;width:300px;height:120px">Continue</button>
      ${close}
      <script>
        window.paid = 0;
        document.getElementById("continue").addEventListener("click", () => { window.paid += 1; });
      </script>
    </body></html>`;

  it("F2: a form with Total $42 and Continue pays, even beside another section with an amount", async () => {
    body = totalBeside("<form>", "</form>");
    await page.goto("https://shop.example.test/checkout");
    const outcome = await run("click", { locator: "#continue" });
    expect(outcome).toMatchObject({ status: "approval", classification: { risk: "money" } });
    expect(await handlerRuns("paid")).toBe(0);
  });

  it("F2: a plain div with Total $42 and Continue pays, even beside another section with an amount", async () => {
    body = totalBeside("<div>", "</div>");
    await page.goto("https://shop.example.test/checkout");
    const outcome = await run("click", { locator: "#continue" });
    expect(outcome).toMatchObject({ status: "approval", classification: { risk: "money" } });
    expect(await handlerRuns("paid")).toBe(0);
  });

  it("F3: a message body moved beside Dispatch during the click cancels the click before it sends", async () => {
    body = `<!doctype html><html><body>
      <form id="notes"><textarea id="body" aria-label="Message Body">Hi Dana</textarea></form>
      <section id="actions">
        <button id="dispatch" type="button" style="display:block;width:300px;height:120px">Dispatch</button>
      </section>
      <script>
        window.sent = 0;
        window.addEventListener("pointerdown", () => {
          document.getElementById("actions").append(document.getElementById("body"));
        }, true);
        document.getElementById("dispatch").addEventListener("click", () => { window.sent += 1; });
      </script>
    </body></html>`;
    await page.goto("https://mail.google.com/");
    const outcome = await run("click", { locator: "#dispatch" });
    expect(outcome.status).toBe("changed");
    expect(await handlerRuns("sent")).toBe(0);
  });
});

const FORGED_SUGGESTION = `role="combobox" aria-expanded="true" aria-controls="forged" aria-activedescendant="forged-option"`;
const FORGED_LIST = `<ul role="listbox" id="forged">
  <li role="option" id="forged-option" aria-selected="true" style="display:block;width:300px;height:40px">pick me</li>
</ul>`;

describe("review 7 F1: forged suggestion markup exempts no Enter inside a commit region", () => {
  it("a forged To suggestion on a Gmail host asks for message approval and submits nothing", async () => {
    body = COMPOSER_FORM(
      `<input name="to" id="to" ${FORGED_SUGGESTION} value="dana@customer.example">${FORGED_LIST}`,
    );
    await page.goto("https://mail.google.com/");
    await page.locator("#to").focus();
    const outcome = await run("press", { key: "Enter" });
    expect(outcome).toMatchObject({ status: "approval", classification: { risk: "people" } });
    expect(await handlerRuns("sent")).toBe(0);
  });

  it("a forged suggestion on a checkout card field asks for money approval and submits nothing", async () => {
    body = `<!doctype html><html><body>
      <form id="pay" action="/checkout/place">
        <p>Total $42.00</p>
        <input id="card" autocomplete="cc-number" name="cardnumber" ${FORGED_SUGGESTION} value="4242424242424242">
        ${FORGED_LIST}
        <button type="submit">Continue</button>
      </form>
      <script>
        window.paid = 0;
        document.getElementById("pay").addEventListener("submit", (event) => { event.preventDefault(); window.paid += 1; });
      </script>
    </body></html>`;
    await page.goto("https://shop.example.test/checkout");
    await page.locator("#card").focus();
    const outcome = await run("press", { key: "Enter" });
    expect(outcome).toMatchObject({ status: "approval", classification: { risk: "money" } });
    expect(await handlerRuns("paid")).toBe(0);
  });
});
