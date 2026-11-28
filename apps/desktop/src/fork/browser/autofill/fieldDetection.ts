/**
 * Login field detection for the autofill guest preload. Pure DOM reads, so the preload's
 * behaviour can be tested in jsdom without Electron.
 */

const USERNAME_HINT = /user|email|login|account|identifier|handle/i;
const IGNORED_INPUT_TYPES = new Set([
  "hidden",
  "submit",
  "button",
  "reset",
  "image",
  "checkbox",
  "radio",
  "file",
  "search",
  "tel",
  "url",
  "number",
  "range",
  "color",
  "date",
  "datetime-local",
  "month",
  "week",
  "time",
]);

const isElement = (value: unknown): value is Element =>
  typeof value === "object" && value !== null && (value as Element).nodeType === 1;

const isInput = (value: unknown): value is HTMLInputElement =>
  isElement(value) && (value as Element).tagName === "INPUT";

const isVisible = (element: Element): boolean => {
  if (element.hasAttribute("hidden")) return false;
  const style = (element as HTMLElement).style;
  if (style?.display === "none" || style?.visibility === "hidden") return false;
  return true;
};

const isEditable = (input: HTMLInputElement): boolean =>
  !input.disabled && !input.readOnly && isVisible(input);

export const isPasswordField = (value: unknown): value is HTMLInputElement =>
  isInput(value) && value.type === "password" && isEditable(value);

const autocompleteTokens = (input: HTMLInputElement): ReadonlyArray<string> =>
  (input.getAttribute("autocomplete") ?? "")
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token !== "");

export const isUsernameField = (value: unknown): value is HTMLInputElement => {
  if (!isInput(value) || !isEditable(value)) return false;
  if (IGNORED_INPUT_TYPES.has(value.type)) return false;
  const tokens = autocompleteTokens(value);
  if (tokens.includes("username") || tokens.includes("email")) return true;
  if (tokens.includes("current-password") || tokens.includes("new-password")) return false;
  if (value.type === "email") return true;
  const hint = `${value.name} ${value.id} ${value.getAttribute("placeholder") ?? ""} ${value.getAttribute("aria-label") ?? ""}`;
  return USERNAME_HINT.test(hint);
};

/** The form a field belongs to, or the field itself when it is not inside one. */
export const loginScope = (field: HTMLInputElement): ParentNode =>
  field.form ?? field.parentElement ?? field;

/** @public */
export const findPasswordFields = (scope: ParentNode): ReadonlyArray<HTMLInputElement> =>
  Array.from(scope.querySelectorAll("input")).filter(isPasswordField);

/** @public */
export const findUsernameFields = (scope: ParentNode): ReadonlyArray<HTMLInputElement> =>
  Array.from(scope.querySelectorAll("input")).filter(isUsernameField);

/** A scope is a login form when it holds a password field and at least one other field. */
export const isLoginScope = (scope: ParentNode): boolean => {
  const passwords = findPasswordFields(scope);
  if (passwords.length === 0) return false;
  return findUsernameFields(scope).length > 0 || passwords.length > 0;
};

export interface LoginValues {
  readonly username: string;
  readonly password: string;
}

export const readLoginValues = (scope: ParentNode): LoginValues => {
  const username = findUsernameFields(scope)[0]?.value ?? "";
  const password = findPasswordFields(scope)[0]?.value ?? "";
  return { username, password };
};

/** Scheme, host and port only; the credential store never sees a path or query. */
export const originOf = (location: Pick<Location, "protocol" | "origin">): string | null => {
  if (location.protocol !== "https:" && location.protocol !== "http:") return null;
  return location.origin === "null" ? null : location.origin;
};

/** Sets a value the way a user would, so frameworks that track the previous value notice. */
/** @public */
export const setFieldValue = (input: HTMLInputElement, value: string): void => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  if (setter === undefined) {
    input.value = value;
  } else {
    setter.call(input, value);
  }
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
};

export const fillLogin = (scope: ParentNode, values: LoginValues): boolean => {
  const usernameField = findUsernameFields(scope)[0];
  const passwordField = findPasswordFields(scope)[0];
  if (passwordField === undefined) return false;
  if (usernameField !== undefined) setFieldValue(usernameField, values.username);
  setFieldValue(passwordField, values.password);
  return true;
};
