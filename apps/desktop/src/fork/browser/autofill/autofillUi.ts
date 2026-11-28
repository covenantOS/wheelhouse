import {
  fillLogin,
  isLoginScope,
  isPasswordField,
  isUsernameField,
  loginScope,
  originOf,
  readLoginValues,
} from "./fieldDetection.ts";

export interface AutofillSuggestion {
  readonly credentialId: string;
  readonly username: string;
}

export interface AutofillTransport {
  readonly query: (origin: string) => Promise<ReadonlyArray<AutofillSuggestion>>;
  readonly fill: (
    origin: string,
    credentialId: string,
  ) => Promise<{ readonly username: string; readonly password: string }>;
  readonly submitted: (payload: {
    readonly origin: string;
    readonly username: string;
    readonly password: string;
  }) => void;
}

export interface AutofillOptions {
  readonly document: Document;
  readonly transport: AutofillTransport;
  readonly location: Pick<Location, "protocol" | "origin">;
}

const HOST_ATTRIBUTE = "data-slp-autofill";
const Z_INDEX = 2147483647;

const menuStyles = `
:host { all: initial; }
.menu {
  position: fixed;
  min-width: 200px;
  max-width: 320px;
  padding: 4px;
  border-radius: 8px;
  border: 1px solid rgba(0, 0, 0, 0.12);
  background: #ffffff;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
  font: 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;
  color: #1a1a1a;
}
.row {
  display: block;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.row:hover, .row:focus-visible { background: rgba(0, 0, 0, 0.06); outline: none; }
`;

export interface AutofillHandle {
  readonly dispose: () => void;
  /** The open menu's shadow root, for tests; the page cannot reach a closed root. */
  readonly menu: () => ShadowRoot | undefined;
}

/**
 * Offers saved logins on focus of a login field and fills on click. It never submits: the user
 * presses the site's own button, so a wrong match cannot sign them in somewhere unintended.
 */
export const installAutofill = (options: AutofillOptions): AutofillHandle => {
  const { document, transport, location } = options;
  const origin = originOf(location);
  if (origin === null) return { dispose: () => {}, menu: () => undefined };

  let suggestions: ReadonlyArray<AutofillSuggestion> | undefined;
  let pending: Promise<void> | undefined;
  let host: HTMLElement | undefined;
  let shadow: ShadowRoot | undefined;
  let anchor: HTMLInputElement | undefined;
  let suppressNextFocus = false;

  const hide = () => {
    host?.remove();
    host = undefined;
    shadow = undefined;
    anchor = undefined;
  };

  const show = (field: HTMLInputElement, entries: ReadonlyArray<AutofillSuggestion>) => {
    hide();
    if (entries.length === 0) return;
    const element = document.createElement("div");
    element.setAttribute(HOST_ATTRIBUTE, "");
    const root = element.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = menuStyles;
    const menu = document.createElement("div");
    menu.className = "menu";
    menu.setAttribute("role", "listbox");
    menu.setAttribute("aria-label", "Saved logins");
    for (const entry of entries) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "row";
      row.setAttribute("role", "option");
      row.textContent = entry.username === "" ? "Saved login" : entry.username;
      row.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        void choose(entry, field);
      });
      menu.append(row);
    }
    root.append(style, menu);
    document.documentElement.append(element);
    const rect = field.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.round(rect.left))}px`;
    menu.style.top = `${Math.round(rect.bottom + 4)}px`;
    menu.style.zIndex = String(Z_INDEX);
    host = element;
    shadow = root;
    anchor = field;
  };

  const choose = async (entry: AutofillSuggestion, field: HTMLInputElement) => {
    const scope = loginScope(field);
    const values = await transport.fill(origin, entry.credentialId);
    fillLogin(scope, values);
    hide();
    const password = Array.from(scope.querySelectorAll("input")).find(isPasswordField);
    suppressNextFocus = true;
    password?.focus();
  };

  const load = (field: HTMLInputElement) => {
    if (suggestions !== undefined) {
      show(field, suggestions);
      return;
    }
    if (pending !== undefined) return;
    pending = transport
      .query(origin)
      .then((entries) => {
        suggestions = entries;
        pending = undefined;
        if (anchor === undefined && field.isConnected) show(field, entries);
      })
      .catch(() => {
        pending = undefined;
      });
  };

  const onFocusIn = (event: Event) => {
    if (suppressNextFocus) {
      suppressNextFocus = false;
      return;
    }
    const target = event.target;
    if (!isUsernameField(target) && !isPasswordField(target)) return;
    if (!isLoginScope(loginScope(target))) return;
    load(target);
  };

  const onFocusOut = (event: Event) => {
    const next = event as FocusEvent;
    if (host === undefined) return;
    const related = next.relatedTarget;
    if (related instanceof Node && host.contains(related)) return;
    hide();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && host !== undefined) {
      event.stopPropagation();
      hide();
    }
  };

  const onSubmit = (event: Event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const scope = target.tagName === "FORM" ? target : loginScope(target as HTMLInputElement);
    if (!isLoginScope(scope)) return;
    const values = readLoginValues(scope);
    if (values.password === "") return;
    transport.submitted({ origin, username: values.username, password: values.password });
  };

  document.addEventListener("focusin", onFocusIn, true);
  document.addEventListener("focusout", onFocusOut, true);
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("submit", onSubmit, true);

  return {
    dispose: () => {
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", onFocusOut, true);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("submit", onSubmit, true);
      hide();
    },
    menu: () => shadow,
  };
};
