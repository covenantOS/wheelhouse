/**
 * The broker's page-side scripts, run in an isolated world: they read structure, never secret
 * values, and the only insertion is `insertBound`, which checks its binding in the same task.
 * Kept as strings so a jsdom test runs the exact bytes the page receives.
 */

const COMMON = String.raw`
const visible = (el) => {
  if (!el || el.hidden || (el.closest && el.closest("[hidden]"))) return false;
  const style = el.ownerDocument.defaultView.getComputedStyle(el);
  return style.display !== "none" && style.visibility !== "hidden";
};
const editable = (el) => !el.disabled && !el.readOnly && visible(el);
const ac = (el) => (el.getAttribute("autocomplete") || "").toLowerCase();
const labelOf = (el) => {
  let text = "";
  if (el.labels && el.labels.length > 0) text = Array.from(el.labels).map((l) => l.textContent || "").join(" ");
  if (!text && el.getAttribute("aria-label")) text = el.getAttribute("aria-label");
  if (!text && el.getAttribute("aria-labelledby")) {
    text = el.getAttribute("aria-labelledby").split(/\s+/).map((id) => { const n = el.ownerDocument.getElementById(id); return n ? n.textContent || "" : ""; }).join(" ");
  }
  if (!text) { const wrap = el.closest("label"); if (wrap) text = wrap.textContent || ""; }
  return text.replace(/\s+/g, " ").trim().slice(0, 120);
};
const SECRET_NAME = /(password|passcode|one.?time|verification.?code|security.?code|otp|2fa|mfa|cvv|cvc|card.?num|credit.?card|ssn|social.?security|routing|account.?num|birth|dob)/i;
const isSecretField = (el) => {
  const type = (el.type || "").toLowerCase();
  const a = ac(el);
  if (type === "password" || /one-time-code|cc-|current-password|new-password|bday/.test(a)) return true;
  return SECRET_NAME.test([el.name, el.id, labelOf(el), el.getAttribute("placeholder") || ""].join(" "));
};
`;

export const GUARD_STYLE_SOURCE = String.raw`(() => {
  const MASK_RULE = 'input[type="password"],input[autocomplete~="one-time-code"],[data-wh-secret]:not([data-wh-revealed]){-webkit-text-security:disc!important;text-security:disc!important}';
  const EYE = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M1.6 8s2.4-4.4 6.4-4.4S14.4 8 14.4 8 12 12.4 8 12.4 1.6 8 1.6 8z"/><circle cx="8" cy="8" r="1.8"/></svg>';
  const start = () => {
    let style = document.getElementById("wh-secret-guard");
    if (style === null) {
      style = document.createElement("style");
      style.id = "wh-secret-guard";
      style.textContent = MASK_RULE;
      (document.head || document.documentElement).appendChild(style);
    }
    if (document.getElementById("wh-secret-eyes") !== null) return;
    if (document.body === null) {
      document.addEventListener("DOMContentLoaded", start, { once: true });
      return;
    }
    const host = document.createElement("div");
    host.id = "wh-secret-eyes";
    host.setAttribute("style", "position:fixed;inset:0;pointer-events:none;z-index:2147483645;");
    const root = host.attachShadow({ mode: "closed" });
    if (globalThis.__WH_TEST__) globalThis.__WH_TEST__.eyes = root;
    const eyeStyle = document.createElement("style");
    eyeStyle.textContent = ".eye{position:fixed;display:none;align-items:center;justify-content:center;width:22px;height:22px;padding:0;border:1px solid oklch(0.47 0.21 268 / .35);border-radius:6px;background:oklch(0.985 0.008 268);color:oklch(0.47 0.21 268);cursor:pointer;pointer-events:auto}.eye.on{background:oklch(0.47 0.21 268);color:oklch(0.985 0.008 268)}.eye svg{width:13px;height:13px}@media (prefers-color-scheme:dark){.eye{background:oklch(0.27 0.03 268);color:oklch(0.8 0.12 268)}.eye.on{background:oklch(0.8 0.12 268);color:oklch(0.27 0.03 268)}}";
    root.appendChild(eyeStyle);
    const eyes = new Map();
    const place = () => {
      for (const [field, eye] of eyes) {
        const revealed = field.hasAttribute("data-wh-revealed");
        eye.classList.toggle("on", revealed);
        eye.setAttribute("aria-pressed", revealed ? "true" : "false");
        eye.setAttribute("aria-label", revealed ? "Hide the filled secret" : "Show the filled secret");
        eye.title = revealed ? "Hide the filled secret" : "Show the filled secret";
        const rect = field.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) { eye.style.display = "none"; continue; }
        eye.style.display = "flex";
        eye.style.left = Math.max(4, Math.min(rect.right - 24, window.innerWidth - 26)) + "px";
        eye.style.top = Math.max(4, rect.top + (rect.height - 22) / 2) + "px";
      }
    };
    const toggle = (field) => {
      if (field.hasAttribute("data-wh-revealed")) {
        const stored = field.getAttribute("data-wh-type");
        if (stored !== null) {
          try { field.type = stored; } catch (error) {}
          field.removeAttribute("data-wh-type");
        }
        field.removeAttribute("data-wh-revealed");
        if (globalThis.__whApplyMask) globalThis.__whApplyMask(field);
      } else {
        field.setAttribute("data-wh-revealed", "1");
        field.style.removeProperty("-webkit-text-security");
        field.style.removeProperty("text-security");
        if ((field.type || "").toLowerCase() === "password") {
          field.setAttribute("data-wh-type", "password");
          try { field.type = "text"; } catch (error) {}
        }
      }
      place();
    };
    const sync = () => {
      const marked = new Set(document.querySelectorAll("[data-wh-secret]"));
      for (const [field, eye] of eyes) {
        if (!marked.has(field) || !field.isConnected) { eye.remove(); eyes.delete(field); }
      }
      for (const field of marked) {
        if (eyes.has(field)) continue;
        const eye = document.createElement("button");
        eye.className = "eye";
        eye.type = "button";
        eye.innerHTML = EYE;
        eye.addEventListener("click", () => toggle(field));
        eyes.set(field, eye);
        root.appendChild(eye);
      }
      place();
    };
    try {
      new MutationObserver(sync).observe(document.documentElement, {
        attributes: true,
        childList: true,
        subtree: true,
        attributeFilter: ["data-wh-secret", "data-wh-revealed", "type"],
      });
    } catch (error) {}
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    document.body.appendChild(host);
    sync();
  };
  if (document.documentElement) start();
  else document.addEventListener("readystatechange", start, { once: true });
})()`;

/**
 * Whether a broker-marked element currently renders its value legibly. Tracks every field the
 * broker has ever marked, so a mark stripped off-screen and re-attached still counts; the
 * isolated-world watch logs each unmasked stretch as a {start,end} window in __whRevealLog.
 */
const REVEAL_WATCH = String.raw`
const whApplyMask = (el) => {
  el.style.setProperty("-webkit-text-security", "disc", "important");
  el.style.setProperty("text-security", "disc", "important");
};
globalThis.__whApplyMask = whApplyMask;
const whMaskWasTampered = (el) => {
  if (el.hasAttribute("data-wh-revealed")) return false;
  const style = el.style;
  if (style.getPropertyValue("-webkit-text-security") === "disc" && style.getPropertyPriority("-webkit-text-security") === "important") return false;
  whApplyMask(el);
  return true;
};
const whUnmasked = (el) => {
  if (!el || !el.isConnected) return false;
  if (el.hasAttribute("data-wh-revealed")) return true;
  const style = el.ownerDocument.defaultView.getComputedStyle(el);
  const webkit = style.webkitTextSecurity;
  const security = (typeof webkit === "string" && webkit !== "" ? webkit : style.textSecurity || "").toLowerCase();
  const masked = ["disc", "circle", "square"].includes(security);
  if (masked) return false;
  const type = (el.type || "").toLowerCase();
  return type !== "password" || security !== "";
};
const whWatchReveals = () => {
  const g = globalThis;
  g.__whRevealLog = Array.isArray(g.__whRevealLog) ? g.__whRevealLog : [];
  g.__whRevealSeen = g.__whRevealSeen || new Set();
  const scan = () => {
    const seen = g.__whRevealSeen;
    const log = g.__whRevealLog;
    if (!seen || !log) return;
    const set = g.__whSecretEls;
    if (set) for (const el of set) seen.add(el);
    const now = Date.now();
    let revealed = 0;
    for (const el of seen) {
      if (el.isConnected && whMaskWasTampered(el)) g.__whRevealUntil = now + 300;
      if (whUnmasked(el)) revealed += 1;
      if (!el.isConnected && !(set && set.has(el))) seen.delete(el);
    }
    if (now < (g.__whRevealUntil || 0)) revealed = Math.max(1, revealed);
    g.__whRevealCurrent = revealed;
    const open = log.length > 0 && log[log.length - 1].end === null;
    if (revealed > 0 && !open) log.push({ start: now, end: null });
    else if (revealed === 0 && open) log[log.length - 1].end = now;
    if (log.length > 64) log.splice(0, log.length - 64);
  };
  g.__whRevealScan = scan;
  if (!g.__whRevealWatch) try {
    g.__whRevealWatch = new MutationObserver(scan);
    g.__whRevealWatch.observe(document.documentElement, {
      attributes: true,
      childList: true,
      characterData: true,
      subtree: true,
      attributeFilter: ["data-wh-secret", "data-wh-revealed", "type", "autocomplete", "style"],
    });
  } catch (error) {}
  scan();
};
`;

const BIND_COMMON = String.raw`
const editableInput = (el) => !!el && el.tagName === "INPUT" && !el.disabled && !el.readOnly;
const bindTo = (nonce, slots) => { globalThis.__whBind = Object.assign({ nonce, origin: location.origin }, slots); };
`;

/**
 * Binds the focused field to this document: the element lives only in the isolated world, keyed
 * by a nonce the main process chose, so a later insertion can prove it lands in the same
 * document and the same element.
 */
export const bindFocus = (nonce: string): string => String.raw`(() => {
  ${BIND_COMMON}
  const el = document.activeElement;
  const frame = !!el && (el.tagName === "IFRAME" || el.tagName === "FRAME");
  const input = el && el.tagName === "INPUT" ? el : null;
  const attr = (name) => (input && input.getAttribute(name) || "").toLowerCase();
  bindTo(${JSON.stringify(nonce)}, { focused: editableInput(input) ? input : null });
  return {
    origin: location.origin,
    topFrame: window.top === window,
    inFrame: frame,
    tag: el && el.tagName ? el.tagName.toLowerCase() : "",
    type: input ? (input.type || "text").toLowerCase() : "",
    autocomplete: attr("autocomplete"),
    name: attr("name"),
    id: attr("id"),
    editable: editableInput(input),
  };
})()`;

export const bindLogin = (nonce: string): string => String.raw`(() => {
  ${COMMON}
  ${BIND_COMMON}
  const passwords = Array.from(document.querySelectorAll('input[type="password"]')).filter(editable);
  const pass = passwords[0];
  if (!pass) { bindTo(${JSON.stringify(nonce)}, {}); return { origin: location.origin, topFrame: window.top === window, user: false, pass: false }; }
  const scope = pass.form || pass.closest("form") || document;
  const inputs = Array.from(scope.querySelectorAll("input")).filter(editable);
  const before = inputs.slice(0, inputs.indexOf(pass)).filter((el) => {
    const type = (el.type || "text").toLowerCase();
    return ["text", "email", "tel", ""].includes(type);
  });
  const hinted = before.filter((el) => /username|email/.test(ac(el)) || /user|email|login|account|identifier/i.test(el.name + " " + el.id));
  const user = hinted.length ? hinted[hinted.length - 1] : before.length ? before[before.length - 1] : null;
  bindTo(${JSON.stringify(nonce)}, { user, pass });
  return { origin: location.origin, topFrame: window.top === window, user: !!user, pass: true };
})()`;

export const bindOtp = (nonce: string): string => String.raw`(() => {
  ${COMMON}
  ${BIND_COMMON}
  const all = Array.from(document.querySelectorAll("input")).filter(editable);
  const byAc = all.filter((el) => /one-time-code/.test(ac(el)));
  let boxes = [];
  let split = false;
  if (byAc.length === 1) boxes = byAc;
  else {
    const singles = all.filter((el) => el.maxLength === 1 && ["text", "tel", "number", "password", ""].includes((el.type || "text").toLowerCase()));
    const groups = new Map();
    singles.forEach((el) => { const key = el.parentElement; if (!groups.has(key)) groups.set(key, []); groups.get(key).push(el); });
    const group = Array.from(groups.values()).find((g) => g.length >= 4 && g.length <= 8);
    if (group) { boxes = group; split = true; }
    else {
      const named = all.filter((el) => ["text", "tel", "number", ""].includes((el.type || "text").toLowerCase()) && /otp|one.?time|verification|security.?code|2fa|mfa|authenticator|passcode|sms.?code|login.?code|auth.?code/i.test([el.name, el.id, labelOf(el), el.getAttribute("placeholder") || ""].join(" ")));
      if (named.length) boxes = [named[0]];
    }
  }
  bindTo(${JSON.stringify(nonce)}, { boxes, split });
  return { origin: location.origin, topFrame: window.top === window, count: boxes.length, split };
})()`;

export type BoundSlot = "focused" | "user" | "pass" | "otp";

export interface InsertOutcome {
  readonly status: "filled" | "navigated" | "origin-mismatch" | "focus-changed" | "not-found";
  readonly mark: string | null;
}

/**
 * Checks and inserts in one synchronous task of the bound document: the nonce proves the
 * document, the origin and top-frame checks prove the page, the bound element must hold focus
 * (the focused slot) or take it (the others), and only then is the value inserted. Nothing on
 * the page can run between the check and the insertion.
 */
export const insertBound = (input: {
  readonly nonce: string;
  readonly origin: string;
  readonly slot: BoundSlot;
  readonly value: string;
  readonly secret: boolean;
  readonly mark: string;
}): string => String.raw`(() => {
  ${REVEAL_WATCH}
  const bind = globalThis.__whBind;
  if (!bind || bind.nonce !== ${JSON.stringify(input.nonce)}) return { status: "navigated", mark: null };
  if (location.origin !== ${JSON.stringify(input.origin)} || bind.origin !== location.origin || window.top !== window) return { status: "origin-mismatch", mark: null };
  const slot = ${JSON.stringify(input.slot)};
  const value = ${JSON.stringify(input.value)};
  const inputSet = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  const setValue = (el, text) => {
    el.focus();
    if (document.activeElement !== el) return false;
    if (typeof el.select === "function") el.select();
    let typed = false;
    try { typed = typeof document.execCommand === "function" && document.execCommand("insertText", false, text); } catch (error) { typed = false; }
    if (!typed || el.value !== text) {
      inputSet.call(el, text);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }
    return true;
  };
  const targets = slot === "otp" ? (bind.boxes || []) : [bind[slot]].filter(Boolean);
  if (targets.length === 0 || targets.some((el) => !el.isConnected)) return { status: "not-found", mark: null };
  if (slot === "focused" && document.activeElement !== targets[0]) return { status: "focus-changed", mark: null };
  const mark = globalThis.__whDocMark || (globalThis.__whDocMark = ${JSON.stringify(input.mark)});
  const parts = slot === "otp" && bind.split ? Array.from(value) : [value];
  for (let index = 0; index < targets.length && index < parts.length; index += 1) {
    if (!setValue(targets[index], parts[index])) return { status: "focus-changed", mark: null };
  }
  if (${input.secret ? "true" : "false"}) {
    const set = globalThis.__whSecretEls || (globalThis.__whSecretEls = new Set());
    targets.forEach((el) => { set.add(el); whApplyMask(el); el.setAttribute("data-wh-secret", mark); });
    whWatchReveals();
  }
  delete bind[slot === "otp" ? "boxes" : slot];
  return { status: "filled", mark };
})()`;

/**
 * Whether this document still holds a value Wheelhouse filled, how many fields hold one, and how
 * many render it legibly right now (`revealed`), with a time-stamped log of every unmasked
 * stretch so a frame's moment can be checked against it. The watch is installed at fill time and
 * again on first read; a field that stays masked never opens a window.
 */
export const SECRET_STATE = String.raw`(() => {
  ${REVEAL_WATCH}
  whWatchReveals();
  const g = globalThis;
  const set = g.__whSecretEls;
  let filled = 0;
  let connected = 0;
  const revealed = typeof g.__whRevealCurrent === "number" ? g.__whRevealCurrent : 0;
  if (set) for (const el of set) {
    if (!el.isConnected) { set.delete(el); continue; }
    connected += 1;
    if (typeof el.value === "string" && el.value !== "") filled += 1;
  }
  const log = Array.isArray(g.__whRevealLog) ? g.__whRevealLog : (g.__whRevealLog = []);
  if (revealed > 0 && !(log.length > 0 && log[log.length - 1].end === null)) {
    log.push({ start: Date.now(), end: null });
  }
  return {
    bearing: filled > 0,
    connected,
    mark: g.__whDocMark || null,
    revealed,
    reveals: log.slice(-64),
  };
})()`;

export const formScan = (selector: string | null): string => String.raw`(() => {
  ${COMMON}
  const root = ${selector === null ? "document" : `document.querySelector(${JSON.stringify(selector)})`};
  if (!root) return { origin: location.origin, fields: [] };
  document.querySelectorAll("[data-wh-field]").forEach((n) => n.removeAttribute("data-wh-field"));
  const skip = ["hidden", "submit", "button", "reset", "image", "checkbox", "radio", "file", "range", "color"];
  const found = Array.from(root.querySelectorAll("input, select, textarea")).filter((el) => {
    const type = (el.type || "text").toLowerCase();
    return !skip.includes(type) && editable(el);
  }).slice(0, 80);
  const fields = found.map((el, index) => {
    const marker = "f" + (index + 1);
    el.setAttribute("data-wh-field", marker);
    const tag = el.tagName.toLowerCase();
    const secret = isSecretField(el);
    return {
      marker,
      tag,
      type: tag === "input" ? (el.type || "text").toLowerCase() : tag,
      name: el.name || "",
      id: el.id || "",
      label: labelOf(el),
      placeholder: el.getAttribute("placeholder") || "",
      autocomplete: ac(el),
      required: !!el.required,
      filled: secret ? false : el.value !== "",
      maxLength: el.maxLength > 0 ? el.maxLength : null,
      options: tag === "select" ? Array.from(el.options).slice(0, 80).map((o) => (o.text || o.value || "").trim()) : [],
    };
  });
  return { origin: location.origin, fields };
})()`;

export const formApply = (
  fields: ReadonlyArray<{ marker: string; value: string }>,
): string => String.raw`(() => {
  ${COMMON}
  const values = ${JSON.stringify(fields)};
  const inputSet = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  const areaSet = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
  let applied = 0;
  const refused = [];
  for (const entry of values) {
    const el = document.querySelector('[data-wh-field="' + entry.marker + '"]');
    if (!el || !editable(el)) continue;
    if (isSecretField(el)) { refused.push(entry.marker); continue; }
    if (el.tagName === "SELECT") {
      const option = Array.from(el.options).find((o) => (o.text || o.value || "").trim() === entry.value);
      if (!option) continue;
      el.value = option.value;
    } else if (el.tagName === "TEXTAREA") areaSet.call(el, entry.value);
    else inputSet.call(el, entry.value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.setAttribute("data-wh-filled", "1");
    applied += 1;
  }
  return { applied, refused };
})()`;

export interface ChipPayload {
  readonly marker: string;
  readonly label: string;
  readonly source: string;
  readonly detail: string;
  readonly updatedAt: string | null;
}

const SOURCE_NAMES: Readonly<Record<string, string>> = {
  keystone: "Keystone",
  flow: "Flow",
  vault: "Vault",
  prefs: "Your default",
  secret: "Saved login",
  human: "You",
};

export const chipsScript = (chips: ReadonlyArray<ChipPayload>): string => String.raw`(() => {
  const chips = ${JSON.stringify(chips)};
  const names = ${JSON.stringify(SOURCE_NAMES)};
  const old = document.getElementById("wh-provenance");
  if (old) old.remove();
  const host = document.createElement("div");
  host.id = "wh-provenance";
  host.setAttribute("style", "position:fixed;inset:0;pointer-events:none;z-index:2147483646;");
  const root = host.attachShadow({ mode: "closed" });
  if (globalThis.__WH_TEST__) globalThis.__WH_TEST__.root = root;
  const style = document.createElement("style");
  style.textContent = ".chip,.tip{position:fixed;font:600 11px/1.5 system-ui,'Segoe UI Variable Text','Segoe UI',sans-serif;color:oklch(0.47 0.21 268);background:oklch(0.985 0.008 268);border:1px solid oklch(0.47 0.21 268 / .28);border-radius:4px;box-shadow:0 1px 2px oklch(0.24 0.035 265 / .12);white-space:nowrap}.chip{display:inline-flex;align-items:center;gap:5px;max-width:160px;padding:1px 6px;overflow:hidden;pointer-events:auto;cursor:default;opacity:0;transform:translateY(2px);transition:opacity 140ms cubic-bezier(0.23,1,0.32,1),transform 140ms cubic-bezier(0.23,1,0.32,1)}.chip.in{opacity:1;transform:none}.dot{width:6px;height:6px;border-radius:1px;background:currentColor;transform:rotate(45deg);flex:none}.label{overflow:hidden;text-overflow:ellipsis}.tip{display:none;max-width:360px;padding:3px 8px;white-space:normal;z-index:1}.tip.show{display:block}@media (prefers-reduced-motion:reduce){.chip{transition:none}}@media (prefers-color-scheme:dark){.chip,.tip{background:oklch(0.27 0.03 268);color:oklch(0.8 0.12 268);border-color:oklch(0.72 0.15 268 / .4)}}";
  root.appendChild(style);
  const ago = (iso, long) => {
    if (!iso) return "";
    const ms = Date.now() - Date.parse(iso);
    if (!(ms >= 0)) return "";
    const days = Math.floor(ms / 86400000);
    if (days >= 1) return long ? " · updated " + days + (days === 1 ? " day" : " days") + " ago" : " · " + days + " d";
    const hours = Math.floor(ms / 3600000);
    if (hours >= 1) return long ? " · updated " + hours + " h ago" : " · " + hours + " h";
    return long ? " · updated just now" : " · now";
  };
  const entries = [];
  for (const chip of chips) {
    const field = document.querySelector('[data-wh-field="' + chip.marker + '"]');
    if (!field) continue;
    const name = names[chip.source] || chip.source;
    const el = document.createElement("div");
    el.className = "chip";
    el.setAttribute("role", "note");
    const dot = document.createElement("span");
    dot.className = "dot";
    const label = document.createElement("span");
    label.className = "label";
    label.textContent = name + ago(chip.updatedAt, false);
    el.append(dot, label);
    const tip = document.createElement("div");
    tip.className = "tip";
    tip.textContent = name + " " + chip.detail + ago(chip.updatedAt, true);
    el.addEventListener("mouseenter", () => tip.classList.add("show"));
    el.addEventListener("mouseleave", () => tip.classList.remove("show"));
    root.append(el, tip);
    entries.push({ field, el, tip });
    field.addEventListener("input", (event) => { if (event.isTrusted) { el.remove(); tip.remove(); } }, { once: true });
  }
  document.documentElement.appendChild(host);
  const measureCanvas = document.createElement("canvas").getContext("2d");
  const textWidth = (field) => {
    if (!measureCanvas || !field.value) return 0;
    const cs = getComputedStyle(field);
    measureCanvas.font = cs.fontStyle + " " + cs.fontWeight + " " + cs.fontSize + " " + cs.fontFamily;
    return measureCanvas.measureText(field.value).width + (parseFloat(cs.paddingLeft) || 0);
  };
  const place = () => {
    for (const { field, el, tip } of entries) {
      if (!el.isConnected) continue;
      const rect = field.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) { el.style.display = "none"; continue; }
      el.style.display = "";
      const width = el.offsetWidth || 90;
      const height = el.offsetHeight || 20;
      const reserved = field.tagName === "SELECT" ? 30 : 10;
      const inside = rect.width >= 200 && rect.height >= height + 8 && textWidth(field) + width + reserved + 8 <= rect.width;
      const left = inside ? rect.right - width - reserved : rect.right - width;
      const top = inside ? rect.top + (rect.height - height) / 2 : rect.top - height - 2;
      el.style.left = Math.max(4, Math.min(left, window.innerWidth - width - 4)) + "px";
      el.style.top = Math.max(4, top) + "px";
      const tipHeight = tip.offsetHeight || 22;
      const tipTop = top - tipHeight - 4 >= 4 ? top - tipHeight - 4 : top + height + 4;
      tip.style.left = Math.max(4, Math.min(left + width - (tip.offsetWidth || 200), window.innerWidth - (tip.offsetWidth || 200) - 4)) + "px";
      tip.style.top = tipTop + "px";
    }
  };
  place();
  requestAnimationFrame(() => { place(); entries.forEach(({ el }) => el.classList.add("in")); });
  const again = () => requestAnimationFrame(place);
  window.addEventListener("scroll", again, true);
  window.addEventListener("resize", again);
  return entries.length;
})()`;

export const CLEAR_CHIPS = `(() => { const n = document.getElementById("wh-provenance"); if (n) n.remove(); return true; })()`;
