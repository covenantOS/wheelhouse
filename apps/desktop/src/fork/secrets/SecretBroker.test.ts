import * as DateTime from "effect/DateTime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  makeBrokerHandlers,
  fieldRole,
  type PageDriver,
  type SecretSources,
} from "./SecretBroker.ts";
import { fingerprintsOf } from "./fingerprint.ts";
import { secretDocuments } from "./secretDocuments.ts";
import type { BrokerJob } from "./jobRegistry.ts";
import { GUARD_STYLE_SOURCE, SECRET_STATE } from "./pageScripts.ts";
import { base32Decode, msLeftInStep, parseTotpSecret, totpAt } from "./totp.ts";

const ORIGIN = "http://localhost:3000";
const REF = `cred:${ORIGIN}#will@acme.test`;
const PASSWORD = "Tr0ub4dor&3-horse-staple";
const SEED = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

const run = (expression: string): unknown => new Function(`return ${expression}`)();

const mockTextSecurity = (read: (element: Element) => string) => {
  vi.spyOn(window, "getComputedStyle").mockImplementation(
    (element) =>
      ({
        webkitTextSecurity: read(element),
        textSecurity: read(element),
      }) as unknown as CSSStyleDeclaration,
  );
};

const textSecurityProperties = new Set(["-webkit-text-security", "text-security"]);
const textSecurityStyles = new WeakMap<CSSStyleDeclaration, Map<string, string>>();
const originalSetProperty = CSSStyleDeclaration.prototype.setProperty;
const originalGetPropertyValue = CSSStyleDeclaration.prototype.getPropertyValue;
const originalGetPropertyPriority = CSSStyleDeclaration.prototype.getPropertyPriority;
const originalRemoveProperty = CSSStyleDeclaration.prototype.removeProperty;

const valuesFor = (style: CSSStyleDeclaration) => {
  const existing = textSecurityStyles.get(style);
  if (existing !== undefined) return existing;
  const created = new Map<string, string>();
  textSecurityStyles.set(style, created);
  return created;
};

interface FakePage extends PageDriver {
  url: string;
  epoch: number;
  frameKey: string;
  readonly evaluated: string[];
  readonly sent: (value: string) => boolean;
}

const driver = (url = `${ORIGIN}/login`): FakePage => {
  const page: FakePage = {
    url,
    epoch: 0,
    frameKey: "7:1:1",
    evaluated: [],
    webContentsId: 41,
    frame: () => ({ frame: page.frameKey, epoch: page.epoch, url: page.url }),
    evaluate: async <T>(expression: string) => {
      page.evaluated.push(expression);
      return run(expression) as T;
    },
    sent: (value) =>
      page.evaluated.some((expression) => expression.includes(JSON.stringify(value))),
  };
  return page;
};

const valueOf = (id: string) => (document.getElementById(id) as HTMLInputElement).value;

const sources = (
  overrides: Partial<SecretSources> = {},
): SecretSources & { passwordCalls: number } => {
  const state = { passwordCalls: 0 };
  return Object.assign(state, {
    usernames: async () => ["will@acme.test"],
    password: async () => {
      state.passwordCalls += 1;
      return PASSWORD;
    },
    totpSeed: async () => parseTotpSecret(SEED),
    totpUsernames: async () => ["will@acme.test"],
    ...overrides,
  });
};

const broker = (page: PageDriver, src: SecretSources, now = () => 59_000) =>
  makeBrokerHandlers({ sources: src, pageFor: () => page, now, sleep: async () => {} });

const job = (tag: string, fields: Record<string, unknown>): BrokerJob => ({
  _tag: tag,
  id: "j1",
  ...fields,
});

beforeEach(() => {
  Object.defineProperty(window, "top", { value: window, configurable: true });
  vi.spyOn(CSSStyleDeclaration.prototype, "setProperty").mockImplementation(function (
    this: CSSStyleDeclaration,
    property,
    value,
    priority,
  ) {
    if (!textSecurityProperties.has(property))
      return originalSetProperty.call(this, property, value, priority);
    const text = value ?? "";
    valuesFor(this).set(property, priority === "important" ? `${text}!important` : text);
  });
  vi.spyOn(CSSStyleDeclaration.prototype, "getPropertyValue").mockImplementation(function (
    this: CSSStyleDeclaration,
    property,
  ) {
    if (!textSecurityProperties.has(property)) return originalGetPropertyValue.call(this, property);
    return (
      valuesFor(this)
        .get(property)
        ?.replace(/!important$/, "") ?? ""
    );
  });
  vi.spyOn(CSSStyleDeclaration.prototype, "getPropertyPriority").mockImplementation(function (
    this: CSSStyleDeclaration,
    property,
  ) {
    if (!textSecurityProperties.has(property))
      return originalGetPropertyPriority.call(this, property);
    return valuesFor(this).get(property)?.endsWith("!important") ? "important" : "";
  });
  vi.spyOn(CSSStyleDeclaration.prototype, "removeProperty").mockImplementation(function (
    this: CSSStyleDeclaration,
    property,
  ) {
    if (!textSecurityProperties.has(property)) return originalRemoveProperty.call(this, property);
    const old =
      valuesFor(this)
        .get(property)
        ?.replace(/!important$/, "") ?? "";
    valuesFor(this).delete(property);
    return old;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  const watch = (globalThis as Record<string, unknown>).__whRevealWatch as
    | MutationObserver
    | undefined;
  watch?.disconnect();
  for (const key of [
    "__whBind",
    "__whSecretEls",
    "__whDocMark",
    "__whRevealLog",
    "__whRevealSeen",
    "__whRevealWatch",
    "__whRevealScan",
    "__whRevealCurrent",
    "__whRevealUntil",
    "__whApplyMask",
  ])
    delete (globalThis as Record<string, unknown>)[key];
  secretDocuments.clear(41);
  document.body.innerHTML = "";
  document.head.innerHTML = "";
  delete (globalThis as { __WH_TEST__?: unknown }).__WH_TEST__;
});

const loginHtml = `
  <form id="login">
    <input id="u" name="username" type="text" autocomplete="username" />
    <input id="p" name="password" type="password" autocomplete="current-password" />
    <button>Sign in</button>
  </form>`;

describe("fill a saved login by reference", () => {
  it("types username then password into the login form and returns no value", async () => {
    document.body.innerHTML = loginHtml;
    const page = driver();
    const src = sources();
    const result = await broker(page, src).fillLogin!(
      job("fillLogin", { tabId: "t1", secretRef: REF }),
    );
    expect(result).toMatchObject({
      id: "j1",
      ok: true,
      reason: "filled",
      detail: { secretBearing: true },
    });
    expect(valueOf("u")).toBe("will@acme.test");
    expect(valueOf("p")).toBe(PASSWORD);
    expect(document.getElementById("p")?.hasAttribute("data-wh-secret")).toBe(true);
    expect(JSON.stringify(result)).not.toContain(PASSWORD);
    expect(secretDocuments.has(41)).toBe(true);
  });

  it("marks the document and holds captures before the password is dispatched, and settles after", async () => {
    document.body.innerHTML = loginHtml;
    const page = driver() as { -readonly [K in keyof FakePage]: FakePage[K] };
    const run = page.evaluate;
    const during: Array<{ pending: boolean; stamp: number }> = [];
    const stampBefore = secretDocuments.stamp(41);
    page.evaluate = async <T>(expression: string) => {
      if (expression.includes(JSON.stringify(PASSWORD))) {
        during.push({ pending: secretDocuments.pending(41), stamp: secretDocuments.stamp(41) });
      }
      return run<T>(expression);
    };
    const result = await broker(page, sources()).fillLogin!(
      job("fillLogin", { tabId: "t1", secretRef: REF }),
    );
    expect(result.ok).toBe(true);
    expect(during).toEqual([{ pending: true, stamp: expect.any(Number) }]);
    expect(during[0]!.stamp).not.toBe(stampBefore);
    expect(secretDocuments.pending(41)).toBe(false);
    expect(secretDocuments.stamp(41)).not.toBe(during[0]!.stamp);
    expect(secretDocuments.exposedAt(41, DateTime.toEpochMillis(DateTime.nowUnsafe()))).toBe(true);
  });

  it("keeps the document bearing when the page script throws mid-insertion", async () => {
    document.body.innerHTML = loginHtml;
    const page = driver() as { -readonly [K in keyof FakePage]: FakePage[K] };
    const run = page.evaluate;
    page.evaluate = async <T>(expression: string) => {
      if (expression.includes(JSON.stringify(PASSWORD))) throw new Error("renderer gone");
      return run<T>(expression);
    };
    await expect(
      broker(page, sources()).fillLogin!(job("fillLogin", { tabId: "t1", secretRef: REF })),
    ).rejects.toThrow("renderer gone");
    expect(secretDocuments.has(41)).toBe(true);
    expect(secretDocuments.pending(41)).toBe(false);
  });

  it("refuses a page on another origin before decrypting anything", async () => {
    document.body.innerHTML = loginHtml;
    for (const url of [
      "https://evil.test/login",
      "https://app.acme.test.evil.test/",
      "http://app.acme.test/login",
      "https://acme.test/",
    ]) {
      const src = sources();
      const page = driver(url);
      expect(
        await broker(page, src).fillLogin!(job("fillLogin", { tabId: "t1", secretRef: REF })),
      ).toEqual({
        id: "j1",
        ok: false,
        reason: "origin-mismatch",
        detail: { secretBearing: false },
      });
      expect(
        await broker(page, src).fill!(job("fill", { tabId: "t1", secretRef: REF })),
      ).toMatchObject({
        reason: "origin-mismatch",
      });
      expect(src.passwordCalls).toBe(0);
      expect(page.sent(PASSWORD)).toBe(false);
    }
  });

  it("refuses when the page's own origin differs from the one the tab reports", async () => {
    document.body.innerHTML = loginHtml;
    const src = sources();
    const page = driver("https://other.acme.test/login");
    const refOther = `cred:https://other.acme.test#will@acme.test`;
    const result = await broker(page, src).fillLogin!(
      job("fillLogin", { tabId: "t1", secretRef: refOther }),
    );
    expect(result.reason).toBe("origin-mismatch");
    expect(src.passwordCalls).toBe(0);
  });

  it("fills only a focused password or username field, and refuses other inputs", async () => {
    document.body.innerHTML = `${loginHtml}<input id="q" type="search" name="q" /><input id="card" name="cardnumber" />`;
    const page = driver();
    const src = sources();
    const handlers = broker(page, src);
    (document.getElementById("q") as HTMLInputElement).focus();
    expect(await handlers.fill!(job("fill", { tabId: "t1", secretRef: REF }))).toMatchObject({
      reason: "not-a-secret-field",
    });
    (document.getElementById("card") as HTMLInputElement).focus();
    expect(await handlers.fill!(job("fill", { tabId: "t1", secretRef: REF }))).toMatchObject({
      reason: "not-a-secret-field",
    });
    expect(src.passwordCalls).toBe(0);
    (document.getElementById("u") as HTMLInputElement).focus();
    expect(await handlers.fill!(job("fill", { tabId: "t1", secretRef: REF }))).toMatchObject({
      ok: true,
    });
    expect(valueOf("u")).toBe("will@acme.test");
    expect(page.sent(PASSWORD)).toBe(false);
    (document.getElementById("p") as HTMLInputElement).focus();
    expect(await handlers.fill!(job("fill", { tabId: "t1", secretRef: REF }))).toMatchObject({
      ok: true,
    });
    expect(valueOf("p")).toBe(PASSWORD);
  });

  it("refuses a focus inside an iframe and a totp reference", async () => {
    document.body.innerHTML = `<iframe id="f" src="about:blank"></iframe>`;
    (document.getElementById("f") as HTMLIFrameElement).focus();
    const src = sources();
    const handlers = broker(driver(), src);
    expect(await handlers.fill!(job("fill", { tabId: "t1", secretRef: REF }))).toMatchObject({
      ok: false,
    });
    expect(
      await handlers.fill!(job("fill", { tabId: "t1", secretRef: `totp:${ORIGIN}#will` })),
    ).toMatchObject({ reason: "denied" });
    expect(src.passwordCalls).toBe(0);
  });

  it("classifies focused fields", () => {
    const base = {
      origin: ORIGIN,
      topFrame: true,
      inFrame: false,
      tag: "input",
      type: "text",
      autocomplete: "",
      name: "",
      id: "",
      editable: true,
    };
    expect(fieldRole({ ...base, type: "password" })).toBe("password");
    expect(fieldRole({ ...base, type: "email" })).toBe("username");
    expect(fieldRole({ ...base, name: "user_login" })).toBe("username");
    expect(fieldRole({ ...base, name: "zip" })).toBeNull();
    expect(fieldRole({ ...base, type: "password", inFrame: true })).toBeNull();
    expect(fieldRole({ ...base, type: "password", editable: false })).toBeNull();
  });
});

describe("totp and the code field", () => {
  it("matches the RFC 6238 SHA-1 vectors", async () => {
    const seed = { secret: SEED, algorithm: "SHA1" as const, digits: 8, period: 30 };
    expect(await totpAt(seed, 59_000)).toBe("94287082");
    expect(await totpAt(seed, 1_111_111_109_000)).toBe("07081804");
    expect(await totpAt(seed, 20_000_000_000_000)).toBe("65353130");
    expect(base32Decode("MZXW6===")).toEqual(Uint8Array.from([102, 111, 111]));
    expect(
      parseTotpSecret(`otpauth://totp/Acme:will?secret=${SEED}&digits=6&period=30&issuer=Acme`),
    ).toMatchObject({ digits: 6, algorithm: "SHA1" });
    expect(parseTotpSecret("not base32 !!")).toBeNull();
    expect(msLeftInStep({ secret: SEED, algorithm: "SHA1", digits: 6, period: 30 }, 29_900)).toBe(
      100,
    );
  });

  it("types the current TOTP code into a one-time-code field", async () => {
    document.body.innerHTML = `<input id="o" name="code" autocomplete="one-time-code" /><input id="q" name="q" />`;
    const page = driver();
    const expected = await totpAt(
      { secret: SEED, algorithm: "SHA1", digits: 6, period: 30 },
      59_000,
    );
    const result = await broker(page, sources()).totp!(
      job("totp", { tabId: "t1", origin: ORIGIN }),
    );
    expect(result).toMatchObject({ id: "j1", ok: true, reason: "filled" });
    expect(valueOf("o")).toBe(expected);
    expect(valueOf("q")).toBe("");
    expect(document.getElementById("o")?.hasAttribute("data-wh-secret")).toBe(true);
    expect(JSON.stringify(result)).not.toContain(expected);
  });

  it("waits for a fresh step when the current one is about to end", async () => {
    document.body.innerHTML = `<input name="otp" autocomplete="one-time-code" />`;
    let now = 29_000;
    const slept: number[] = [];
    const handlers = makeBrokerHandlers({
      sources: sources(),
      pageFor: () => driver(),
      now: () => now,
      sleep: async (ms) => {
        slept.push(ms);
        now += ms;
      },
    });
    expect((await handlers.totp!(job("totp", { tabId: "t1", origin: ORIGIN }))).ok).toBe(true);
    expect(slept).toEqual([1_200]);
  });

  it("fills split digit boxes with an emailed code and reports no-seed and no-field", async () => {
    document.body.innerHTML = `<div>${[1, 2, 3, 4, 5, 6].map((n) => `<input class="d" maxlength="1" id="d${n}" />`).join("")}</div>`;
    const page = driver();
    const handlers = broker(page, sources({ totpSeed: async () => null }));
    expect(await handlers.totp!(job("totp", { tabId: "t1", origin: ORIGIN }))).toMatchObject({
      ok: false,
      reason: "no-seed",
    });
    expect(
      await handlers.otpCode!(job("otpCode", { tabId: "t1", origin: ORIGIN, code: "482913" })),
    ).toMatchObject({ ok: true });
    expect(
      Array.from(document.querySelectorAll<HTMLInputElement>(".d"))
        .map((el) => el.value)
        .join(""),
    ).toBe("482913");
    document.body.innerHTML = `<input name="q" />`;
    expect(
      await handlers.otpCode!(job("otpCode", { tabId: "t1", origin: ORIGIN, code: "482913" })),
    ).toMatchObject({ reason: "not-found" });
    expect(
      await handlers.otpCode!(
        job("otpCode", { tabId: "t1", origin: "https://evil.test", code: "482913" }),
      ),
    ).toMatchObject({ reason: "origin-mismatch" });
  });
});

describe("refs", () => {
  it("lists references and the 2FA flag without secrets", async () => {
    const result = await broker(driver(), sources()).refs!(job("refs", { origin: ORIGIN }));
    expect(result).toEqual({
      id: "j1",
      ok: true,
      reason: "done",
      detail: { refs: [REF], hasTotp: true },
    });
  });
});

describe("forms", () => {
  const formHtml = `
    <form>
      <label for="e">Email</label><input id="e" name="email" type="email" />
      <label for="ph">Phone</label><input id="ph" name="phone" type="tel" />
      <label for="pw">Password</label><input id="pw" name="pw" type="password" value="hunter2-existing" />
      <label for="s">State</label><select id="s"><option>Choose</option><option>FL</option></select>
      <input type="hidden" name="csrf" value="x" />
      <input id="cc" name="cardnumber" value="4242 4242 4242 4242" />
    </form>`;

  it("scans a form without returning secret values and applies planned values, refusing secret fields", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse("2026-11-17T12:00:00.000Z"));
    document.body.innerHTML = formHtml;
    const page = driver();
    const handlers = broker(page, sources());
    const scan = await handlers.formRead!(job("formRead", { tabId: "t1", selector: null }));
    const text = JSON.stringify(scan);
    expect(text).not.toContain("hunter2-existing");
    expect(text).not.toContain("4242");
    const fields = (
      scan.data as {
        fields: Array<{ marker: string; label: string; filled: boolean; type: string }>;
      }
    ).fields;
    expect(fields.map((field) => [field.marker, field.label, field.type, field.filled])).toEqual([
      ["f1", "Email", "email", false],
      ["f2", "Phone", "tel", false],
      ["f3", "Password", "password", false],
      ["f4", "State", "select", true],
      ["f5", "", "text", false],
    ]);
    (globalThis as { __WH_TEST__?: unknown }).__WH_TEST__ = {};
    const applied = await handlers.formFill!(
      job("formFill", {
        tabId: "t1",
        origin: ORIGIN,
        fields: [
          { marker: "f1", value: "ray@kincaid.test" },
          { marker: "f2", value: "813-555-0142" },
          { marker: "f3", value: "should-never-type" },
          { marker: "f4", value: "FL" },
          { marker: "f5", value: "4111111111111111" },
        ],
        chips: [
          {
            marker: "f1",
            label: "Email",
            source: "keystone",
            detail: "client_profile.contacts[0].email",
            updatedAt: "2026-11-15T12:00:00.000Z",
          },
          { marker: "f2", label: "Phone", source: "prefs", detail: "phone", updatedAt: null },
        ],
      }),
    );
    expect(applied).toMatchObject({ ok: true, data: { applied: 3 } });
    expect((document.getElementById("e") as HTMLInputElement).value).toBe("ray@kincaid.test");
    expect((document.getElementById("pw") as HTMLInputElement).value).toBe("hunter2-existing");
    expect((document.getElementById("cc") as HTMLInputElement).value).toBe("4242 4242 4242 4242");
    expect((document.getElementById("s") as HTMLSelectElement).value).toBe("FL");
    const root = ((globalThis as { __WH_TEST__?: { root?: ShadowRoot } }).__WH_TEST__ ?? {}).root;
    const chipTexts = Array.from(root?.querySelectorAll(".chip") ?? []).map(
      (chip) => chip.textContent,
    );
    expect(chipTexts).toEqual(["Keystone · 2 d", "Your default"]);
    const tipTexts = Array.from(root?.querySelectorAll(".tip") ?? []).map((tip) => tip.textContent);
    expect(tipTexts).toEqual([
      "Keystone client_profile.contacts[0].email · updated 2 days ago",
      "Your default phone",
    ]);
    vi.useRealTimers();
  });

  it("refuses to apply on a page other than the one scanned", async () => {
    document.body.innerHTML = formHtml;
    const result = await broker(driver("https://evil.test/"), sources()).formFill!(
      job("formFill", {
        tabId: "t1",
        origin: ORIGIN,
        fields: [{ marker: "f1", value: "x@y.z" }],
        chips: [],
      }),
    );
    expect(result).toMatchObject({ ok: false, reason: "origin-mismatch" });
    expect((document.getElementById("e") as HTMLInputElement).value).toBe("");
  });
});

describe("screenshot guard", () => {
  it("masks filled and password fields at the source, once", () => {
    vi.useFakeTimers();
    run(GUARD_STYLE_SOURCE);
    run(GUARD_STYLE_SOURCE);
    const styles = document.querySelectorAll("#wh-secret-guard");
    expect(styles.length).toBe(1);
    expect(styles[0]?.textContent).toContain("text-security");
    expect(styles[0]?.textContent).toContain("data-wh-secret");
    expect(styles[0]?.textContent).toContain("data-wh-revealed");
    vi.useRealTimers();
  });

  it("reports an inline text-security override as revealed", async () => {
    document.body.innerHTML = loginHtml;
    run(GUARD_STYLE_SOURCE);
    await broker(driver(), sources()).fillLogin!(job("fillLogin", { tabId: "t1", secretRef: REF }));
    const field = document.getElementById("p") as HTMLInputElement;
    field.style.setProperty("-webkit-text-security", "none", "important");
    mockTextSecurity(() => "none");
    expect((run(SECRET_STATE) as { revealed: number }).revealed).toBe(1);
  });

  it("does not let a higher-specificity stylesheet silently expose a filled secret", async () => {
    document.body.innerHTML = loginHtml;
    run(GUARD_STYLE_SOURCE);
    await broker(driver(), sources()).fillLogin!(job("fillLogin", { tabId: "t1", secretRef: REF }));
    const field = document.getElementById("p") as HTMLInputElement;
    const override = document.createElement("style");
    override.textContent =
      "form#login input#p[data-wh-secret]{-webkit-text-security:none!important;text-security:none!important}";
    document.head.appendChild(override);
    mockTextSecurity((element) => {
      if (!(element instanceof HTMLInputElement)) return "none";
      return element.style.getPropertyValue("-webkit-text-security") || "none";
    });
    const state = run(SECRET_STATE) as { revealed: number };
    const computed = window.getComputedStyle(field) as CSSStyleDeclaration & {
      webkitTextSecurity?: string;
      textSecurity?: string;
    };
    const masked = ["disc", "circle", "square"].includes(
      computed.webkitTextSecurity ?? computed.textSecurity ?? "",
    );
    expect(state.revealed > 0 || masked).toBe(true);
  });

  it("source-masks a non-password secret when compositor motion changes its bounds", async () => {
    document.body.innerHTML = `<input id="o" name="code" type="text" autocomplete="one-time-code" />`;
    run(GUARD_STYLE_SOURCE);
    const page = driver();
    const result = await broker(page, sources()).otpCode!(
      job("otpCode", { tabId: "t1", origin: ORIGIN, code: "482913" }),
    );
    expect(result.ok).toBe(true);
    mockTextSecurity(() => "disc");
    const field = document.getElementById("o") as HTMLInputElement;
    expect(field.type).toBe("text");
    expect(field.hasAttribute("data-wh-secret")).toBe(true);
    let x = 10;
    Object.defineProperty(field, "getBoundingClientRect", {
      value: () => ({ x, y: 20, width: 100, height: 24 }),
    });
    expect((run(SECRET_STATE) as { revealed: number }).revealed).toBe(0);
    x += 100;
    expect((run(SECRET_STATE) as { revealed: number }).revealed).toBe(0);
    expect(document.getElementById("wh-secret-guard")?.textContent).toContain(
      "-webkit-text-security:disc",
    );
  });

  it("offers one reveal toggle per filled field, and hiding again restores the mask", async () => {
    document.body.innerHTML = loginHtml;
    (globalThis as { __WH_TEST__?: { eyes?: ShadowRoot } }).__WH_TEST__ = {};
    run(GUARD_STYLE_SOURCE);
    const page = driver();
    const src = sources();
    const result = await broker(page, src).fillLogin!(
      job("fillLogin", { tabId: "t1", secretRef: REF }),
    );
    expect(result.ok).toBe(true);
    const field = document.getElementById("p") as HTMLInputElement;
    const eyes = ((globalThis as { __WH_TEST__?: { eyes?: ShadowRoot } }).__WH_TEST__ ?? {}).eyes;
    await vi.waitFor(() => expect(eyes?.querySelectorAll("button").length).toBe(1));
    const eye = eyes!.querySelector("button")!;
    expect(eye.title).toMatch(/show/i);
    const secretState = () =>
      run(SECRET_STATE) as {
        revealed: number;
        reveals: Array<{ start: number; end: number | null }>;
      };
    expect(secretState().revealed).toBe(0);
    eye.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(field.hasAttribute("data-wh-revealed")).toBe(true);
    expect(field.type).toBe("text");
    await vi.waitFor(() => expect(secretState().revealed).toBe(1));
    eye.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(field.hasAttribute("data-wh-revealed")).toBe(false);
    expect(field.type).toBe("password");
    await vi.waitFor(() => expect(secretState().revealed).toBe(0));
  });

  it("reports reveal windows from the moment the field was filled, not from first probe", async () => {
    document.body.innerHTML = loginHtml;
    run(GUARD_STYLE_SOURCE);
    const page = driver();
    await broker(page, sources()).fillLogin!(job("fillLogin", { tabId: "t1", secretRef: REF }));
    const field = document.getElementById("p") as HTMLInputElement;
    field.setAttribute("data-wh-revealed", "1");
    await vi.waitFor(() => {
      const state = run(SECRET_STATE) as {
        revealed: number;
        reveals: Array<{ start: number; end: number | null }>;
      };
      expect(state.revealed).toBe(1);
      expect(state.reveals.length).toBeGreaterThan(0);
      expect(state.reveals.at(-1)!.end).toBeNull();
    });
    field.removeAttribute("data-wh-revealed");
    await vi.waitFor(() => {
      const state = run(SECRET_STATE) as {
        revealed: number;
        reveals: Array<{ start: number; end: number | null }>;
      };
      expect(state.revealed).toBe(0);
      expect(state.reveals.at(-1)!.end).not.toBeNull();
    });
  });
});

describe("a fill is bound to one document, frame and focus", () => {
  const fillLogin = (page: FakePage, src: SecretSources) =>
    broker(page, src).fillLogin!(job("fillLogin", { tabId: "t1", secretRef: REF }));

  it("aborts, without sending the value, when the page redirects during the decrypt", async () => {
    document.body.innerHTML = loginHtml;
    const page = driver();
    const src = sources({
      password: async () => {
        page.epoch += 1;
        page.url = "https://evil.test/collect";
        return PASSWORD;
      },
    });
    expect(await fillLogin(page, src)).toMatchObject({ ok: false, reason: "navigated" });
    expect(page.sent(PASSWORD)).toBe(false);
    expect(valueOf("p")).toBe("");
    expect(secretDocuments.has(41)).toBe(false);
  });

  it("aborts a same-origin navigation main has seen, and a frame swapped for another", async () => {
    for (const change of [
      (page: FakePage) => {
        page.epoch += 1;
      },
      (page: FakePage) => {
        page.frameKey = "9:4:1";
      },
    ]) {
      document.body.innerHTML = loginHtml;
      const page = driver();
      const src = sources({
        password: async () => {
          change(page);
          return PASSWORD;
        },
      });
      expect(await fillLogin(page, src)).toMatchObject({ ok: false, reason: "navigated" });
      expect(page.sent(PASSWORD)).toBe(false);
    }
  });

  it("aborts in the page when a new document replaced the bound one before main heard", async () => {
    document.body.innerHTML = loginHtml;
    const page = driver();
    const src = sources({
      password: async () => {
        delete (globalThis as Record<string, unknown>)["__whBind"];
        return PASSWORD;
      },
    });
    expect(await fillLogin(page, src)).toMatchObject({ ok: false, reason: "navigated" });
    expect(valueOf("p")).toBe("");
  });

  it("aborts when focus moves into an iframe, or to another field, during the fill", async () => {
    for (const steal of ["f", "u"]) {
      document.body.innerHTML = `${loginHtml}<iframe id="f" src="about:blank"></iframe>`;
      (document.getElementById("p") as HTMLInputElement).focus();
      const page = driver();
      const src = sources({
        password: async () => {
          (document.getElementById(steal) as HTMLElement).focus();
          return PASSWORD;
        },
      });
      const result = await broker(page, src).fill!(job("fill", { tabId: "t1", secretRef: REF }));
      expect(result).toMatchObject({ ok: false, reason: "focus-changed" });
      expect(valueOf("p")).toBe("");
      expect(valueOf("u")).toBe("");
    }
  });

  it("aborts a TOTP fill when the page redirects while the code is generated", async () => {
    document.body.innerHTML = `<input id="o" name="code" autocomplete="one-time-code" />`;
    const page = driver();
    const src = sources({
      totpSeed: async () => {
        page.epoch += 1;
        page.url = "https://evil.test/";
        return parseTotpSecret(SEED);
      },
    });
    const result = await broker(page, src).totp!(job("totp", { tabId: "t1", origin: ORIGIN }));
    expect(result).toMatchObject({ ok: false, reason: "navigated" });
    expect(valueOf("o")).toBe("");
  });

  it("reports keyed fingerprints of the filled value and never the value", async () => {
    document.body.innerHTML = loginHtml;
    const page = driver();
    const result = await broker(page, sources({ password: async () => "hunter2!" })).fillLogin!(
      job("fillLogin", { tabId: "t1", secretRef: REF, fingerprintKey: "1234567.7654321" }),
    );
    const prints = (result.detail?.["fingerprints"] ?? []) as ReadonlyArray<string>;
    expect(prints[0]).toBe("8:z2mscq:8md08h");
    expect(JSON.stringify(result)).not.toContain("hunter2!");
    expect(fingerprintsOf("hunter2!", { a: 1_234_567, b: 7_654_321 })[0]).toBe("8:z2mscq:8md08h");
  });
});

describe("secret state", () => {
  it("is bearing after a fill, and clears when the fields empty or the page navigates", async () => {
    document.body.innerHTML = loginHtml;
    const page = driver();
    const handlers = broker(page, sources());
    expect(await handlers.secretState!(job("secretState", { tabId: "t1" }))).toMatchObject({
      detail: { bearing: false },
    });
    await handlers.fillLogin!(job("fillLogin", { tabId: "t1", secretRef: REF }));
    expect(await handlers.secretState!(job("secretState", { tabId: "t1" }))).toMatchObject({
      detail: { bearing: true },
    });
    (document.getElementById("p") as HTMLInputElement).value = "";
    expect(await handlers.secretState!(job("secretState", { tabId: "t1" }))).toMatchObject({
      detail: { bearing: false },
    });
    await handlers.fillLogin!(job("fillLogin", { tabId: "t1", secretRef: REF }));
    expect(await handlers.secretState!(job("secretState", { tabId: "t1" }))).toMatchObject({
      detail: { bearing: true },
    });
    page.epoch += 1;
    expect(await handlers.secretState!(job("secretState", { tabId: "t1" }))).toMatchObject({
      detail: { bearing: false },
    });
    expect(secretDocuments.has(41)).toBe(false);
  });
});
