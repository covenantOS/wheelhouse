import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import * as ServerBrowserPage from "../../../preview/ServerBrowserPage.ts";

let browser: Browser;
let page: Page;

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});

afterAll(async () => {
  await browser?.close();
});

beforeEach(async () => {
  if (page !== undefined && !page.isClosed()) await page.close();
  page = await browser.newPage();
  await page.setContent(`<input id="search" aria-label="Search">
    <input id="pin" type="password">
    <div id="note" contenteditable="true">half-written note</div>`);
});

describe("p6-2 bug 3: type reports exactly what landed and can replace", () => {
  it("a plain type appends and reports the whole field, so a retry is visible", async () => {
    expect(await ServerBrowserPage.type(page, { locator: "#search", text: "invoice" })).toEqual({
      value: "invoice",
    });
    expect(await ServerBrowserPage.type(page, { locator: "#search", text: "invoice" })).toEqual({
      value: "invoiceinvoice",
    });
  });

  it("clear=true sets the field, so typing the same text twice leaves it once", async () => {
    for (let attempt = 0; attempt < 2; attempt += 1)
      expect(
        await ServerBrowserPage.type(page, { locator: "#search", text: "invoice", clear: true }),
      ).toEqual({ value: "invoice" });
    expect(await page.locator("#search").inputValue()).toBe("invoice");
    await page.locator("#note").focus();
    for (let attempt = 0; attempt < 2; attempt += 1)
      expect(await ServerBrowserPage.type(page, { text: "final note", clear: true })).toEqual({
        value: "final note",
      });
  });

  it("a password field's value is never read back", async () => {
    expect(await ServerBrowserPage.type(page, { locator: "#pin", text: "hunter2" })).toEqual({
      value: null,
    });
  });
});
