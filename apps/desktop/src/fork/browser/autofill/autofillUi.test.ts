import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { installAutofill, type AutofillHandle, type AutofillTransport } from "./autofillUi.ts";
import {
  fillLogin,
  isLoginScope,
  isPasswordField,
  isUsernameField,
  originOf,
  readLoginValues,
} from "./fieldDetection.ts";

const handles: Array<AutofillHandle> = [];

const loginForm = (): HTMLFormElement => {
  document.body.innerHTML = `
    <form id="login">
      <input id="user" name="email" type="email" autocomplete="username" />
      <input id="pass" name="password" type="password" autocomplete="current-password" />
      <button type="submit">Sign in</button>
    </form>`;
  const form = document.querySelector("form");
  if (form === null) throw new Error("form missing");
  return form;
};

const install = (transport: AutofillTransport, origin = "https://mail.example") => {
  const handle = installAutofill({
    document,
    transport,
    location: { protocol: "https:", origin },
  });
  handles.push(handle);
  return handle;
};

const fakeTransport = (
  suggestions = [{ credentialId: "cred-1", username: "will@example.com" }],
) => {
  const transport: AutofillTransport = {
    query: vi.fn(async () => suggestions),
    fill: vi.fn(async () => ({ username: "will@example.com", password: "first password" })),
    submitted: vi.fn(),
  };
  return transport;
};

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

afterEach(() => {
  for (const handle of handles.splice(0)) handle.dispose();
  document.body.innerHTML = "";
});

describe("field detection", () => {
  it("recognises username and password fields", () => {
    loginForm();
    expect(isUsernameField(document.querySelector("#user"))).toBe(true);
    expect(isPasswordField(document.querySelector("#pass"))).toBe(true);
    expect(isUsernameField(document.querySelector("#pass"))).toBe(false);
    expect(isPasswordField(document.querySelector("#user"))).toBe(false);
  });

  it("ignores hidden, disabled and read-only fields", () => {
    document.body.innerHTML = `
      <input id="a" type="password" disabled />
      <input id="b" type="password" readonly />
      <input id="c" type="password" hidden />
      <input id="d" type="hidden" name="username" />`;
    for (const id of ["a", "b", "c", "d"]) {
      expect(isPasswordField(document.querySelector(`#${id}`))).toBe(false);
    }
  });

  it("treats a form with a password field as a login form", () => {
    const form = loginForm();
    expect(isLoginScope(form)).toBe(true);
    expect(readLoginValues(form)).toEqual({ username: "", password: "" });
  });

  it("fills both fields and fires input and change", () => {
    const form = loginForm();
    const user = document.querySelector<HTMLInputElement>("#user");
    const pass = document.querySelector<HTMLInputElement>("#pass");
    if (user === null || pass === null) throw new Error("fields missing");
    const events: Array<string> = [];
    user.addEventListener("input", () => events.push("user-input"));
    pass.addEventListener("change", () => events.push("pass-change"));
    expect(fillLogin(form, { username: "will", password: "secret" })).toBe(true);
    expect(user.value).toBe("will");
    expect(pass.value).toBe("secret");
    expect(events).toEqual(["user-input", "pass-change"]);
  });

  it("refuses non-web origins", () => {
    expect(originOf({ protocol: "file:", origin: "null" })).toBeNull();
    expect(originOf({ protocol: "https:", origin: "https://mail.example" })).toBe(
      "https://mail.example",
    );
  });
});

describe("autofill menu", () => {
  it("offers saved logins on focus and fills on click without submitting", async () => {
    loginForm();
    const transport = fakeTransport();
    const handle = install(transport);
    const user = document.querySelector<HTMLInputElement>("#user");
    if (user === null) throw new Error("field missing");

    user.focus();
    await flush();

    expect(transport.query).toHaveBeenCalledWith("https://mail.example");
    const menu = handle.menu();
    expect(menu).toBeDefined();
    const rows = Array.from(menu?.querySelectorAll("button") ?? []);
    expect(rows.map((row) => row.textContent)).toEqual(["will@example.com"]);

    rows[0]?.click();
    await flush();

    expect(transport.fill).toHaveBeenCalledWith("https://mail.example", "cred-1");
    expect(document.querySelector<HTMLInputElement>("#user")?.value).toBe("will@example.com");
    expect(document.querySelector<HTMLInputElement>("#pass")?.value).toBe("first password");
    expect(transport.submitted).not.toHaveBeenCalled();
    expect(handle.menu()).toBeUndefined();
  });

  it("shows nothing when the origin has no saved logins", async () => {
    loginForm();
    const transport = fakeTransport([]);
    const handle = install(transport);
    document.querySelector<HTMLInputElement>("#user")?.focus();
    await flush();
    expect(transport.query).toHaveBeenCalled();
    expect(handle.menu()).toBeUndefined();
  });

  it("queries once per page and reuses the answer", async () => {
    loginForm();
    const transport = fakeTransport();
    install(transport);
    document.querySelector<HTMLInputElement>("#user")?.focus();
    await flush();
    document.querySelector<HTMLInputElement>("#pass")?.focus();
    await flush();
    expect(transport.query).toHaveBeenCalledTimes(1);
  });

  it("closes on Escape", async () => {
    loginForm();
    const transport = fakeTransport();
    const handle = install(transport);
    document.querySelector<HTMLInputElement>("#user")?.focus();
    await flush();
    expect(handle.menu()).toBeDefined();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(handle.menu()).toBeUndefined();
  });

  it("does nothing on a page that is not a login form", async () => {
    document.body.innerHTML = `<input id="search" name="q" type="text" />`;
    const transport = fakeTransport();
    install(transport);
    document.querySelector<HTMLInputElement>("#search")?.focus();
    await flush();
    expect(transport.query).not.toHaveBeenCalled();
  });
});

describe("save prompt", () => {
  it("reports a submitted login form with its values", () => {
    const form = loginForm();
    const transport = fakeTransport();
    install(transport);
    const user = document.querySelector<HTMLInputElement>("#user");
    const pass = document.querySelector<HTMLInputElement>("#pass");
    if (user === null || pass === null) throw new Error("fields missing");
    user.value = "will@example.com";
    pass.value = "typed password";

    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    expect(transport.submitted).toHaveBeenCalledWith({
      origin: "https://mail.example",
      username: "will@example.com",
      password: "typed password",
    });
  });

  it("stays quiet when the password is empty", () => {
    const form = loginForm();
    const transport = fakeTransport();
    install(transport);
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(transport.submitted).not.toHaveBeenCalled();
  });

  it("stays quiet for a form without a password field", () => {
    document.body.innerHTML = `<form id="search"><input name="q" type="text" /></form>`;
    const transport = fakeTransport();
    install(transport);
    document
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(transport.submitted).not.toHaveBeenCalled();
  });
});
