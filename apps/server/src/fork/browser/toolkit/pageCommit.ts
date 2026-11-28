/**
 * Which page actions spend money or message people, read from the page itself. Named commits
 * count everywhere; on a detected checkout or composer ambiguous commits fail closed; everything
 * else stays input.
 */
import {
  canonicalKeyChord,
  type ActionPreview,
  type KeyChord,
  type PeopleRecipientKind,
  type RiskClass,
} from "@t3tools/contracts";

export type ProbeTargetSpec =
  | { readonly kind: "point"; readonly x: number; readonly y: number }
  | { readonly kind: "focus" }
  | { readonly kind: "none" };

export interface ProbedTarget {
  readonly tag: string;
  readonly role: string;
  readonly type: string;
  readonly name: string;
  readonly href: string | null;
  readonly link: string | null;
  readonly formAction: string | null;
  readonly formMethod: string | null;
  readonly editable: boolean;
  readonly multiline: boolean;
  readonly submit: boolean;
  readonly inForm: boolean;
  readonly frame: boolean;
  readonly dialog: string | null;
  readonly messageField: boolean;
  readonly recipientField: boolean;
  /** Inside a frame below the top document. */
  readonly framed?: boolean | undefined;
  /** Inside a closed shadow root, read through CDP rather than the page's own DOM. */
  readonly closedRoot?: boolean | undefined;
  /**
   * The control's commit scope: its owning form, else its
   * owning dialog, else the nearest ancestor below body of a form-less composer's body or recipient
   * field, or the nearest ancestor (body included) of a form-less checkout's amount or payment field,
   * that holds commit controls; else null.
   */
  readonly scope?: CommitScope | null | undefined;
  /** The scope holds a message body or recipient field, at any depth. */
  readonly scopeMessage?: boolean | undefined;
  /** The scope holds a currency amount, payment or card fields, or a listed processor's frame. */
  readonly scopeMoney?: boolean | undefined;
  /** Cross-origin frames in the scope that nothing can read (processor and embed frames aside). */
  readonly scopeOpaqueFrames?: number | undefined;
  /** Editable amounts in the scope: numeric fields labelled or flanked by a currency, as "$500". */
  readonly scopeAmounts?: ReadonlyArray<string> | undefined;
  /** A formatting toggle: `aria-pressed`, or inside a `role=toolbar`. */
  readonly toggle?: boolean | undefined;
  /** In a search form (`role=search`, `type=search`). */
  readonly inSearch?: boolean | undefined;
  /** A button that only steps the number field it sits beside (Ant, MUI and Chakra steppers). */
  readonly stepper?: boolean | undefined;
}

export type CommitScope = "form" | "dialog" | "composer" | "checkout";

export interface PageProbe {
  readonly url: string;
  readonly checkout: ReadonlyArray<string>;
  readonly compose: ReadonlyArray<string>;
  readonly target: ProbedTarget | null;
  readonly recipients: ReadonlyArray<string>;
  readonly body: string | null;
  readonly amount: string | null;
  /** The document's `performance.timeOrigin`, which changes with every new document. */
  readonly timeOrigin?: number | undefined;
  /** How many amounts, payment or card fields and processor frames the whole page shows. */
  readonly moneyEvidence?: number | undefined;
}

/** What site skills know about an origin: an endpoint of that class exists there. */
export interface SiteCapability {
  readonly money: boolean;
  readonly people: boolean;
  /** Extra send shortcuts the site defines, spelled like "Alt+S". */
  readonly sendShortcuts?: ReadonlyArray<string> | undefined;
  /** Controls site skills name as sending, by accessible name; they always count. */
  readonly messageControls?: ReadonlyArray<string> | undefined;
  /** Controls site skills name as paying, by accessible name; they always count. */
  readonly moneyControls?: ReadonlyArray<string> | undefined;
}

export const NO_SITE_CAPABILITY: SiteCapability = { money: false, people: false };

export type PageOperation =
  | "click"
  | "press"
  | "dialog"
  | "evaluate"
  | "scriptWrite"
  | "type"
  | "hover"
  | "select"
  | "drag"
  | "upload"
  | "scroll"
  | "navigate"
  | "open"
  | "close"
  | "status"
  | "snapshot"
  | "waitFor"
  | "recordingStart"
  | "recordingStop"
  | "resize"
  | "setColorScheme";

export interface PageClassification {
  readonly risk: RiskClass;
  readonly why: string;
  readonly recipient: PeopleRecipientKind | null;
  readonly preview: ActionPreview | null;
  readonly fingerprint: string | null;
}

const MESSAGE_HOSTS: ReadonlyArray<RegExp> = [
  /^mail\.google\.com$/,
  /^outlook\.(live|office|office365)\.com$/,
  /^(app|[a-z0-9-]+)\.slack\.com$/,
  /^teams\.(microsoft|live)\.com$/,
  /^app\.gohighlevel\.com$/,
  /^app\.leadconnectorhq\.com$/,
  /^(www\.)?discord\.com$/,
  /^web\.whatsapp\.com$/,
  /^messages\.google\.com$/,
  /^voice\.google\.com$/,
  /^chat\.google\.com$/,
  /^(www\.)?messenger\.com$/,
  /^mail\.yahoo\.com$/,
  /^mail\.proton\.me$/,
  /^app\.fastmail\.com$/,
];
const MESSAGE_PATHS: ReadonlyArray<readonly [RegExp, RegExp]> = [
  [/^(www\.)?linkedin\.com$/, /^\/messaging\b/],
  [/^(www\.)?facebook\.com$/, /^\/messages\b/],
  [/^(www\.)?(x|twitter)\.com$/, /^\/(compose|messages|i\/chat)\b/],
  [/^app\.keystonecloud\.ai$/, /^\/team-chat(\/|$)/],
];
const CHECKOUT_HOSTS: ReadonlyArray<RegExp> = [
  /^checkout\.stripe\.com$/,
  /^buy\.stripe\.com$/,
  /^invoice\.stripe\.com$/,
  /^pay\.google\.com$/,
  /^checkout\.shopify\.com$/,
  /^(www\.)?paypal\.com$/,
  /^secure\.checkout\.visa\.com$/,
  /^pay\.amazon\.com$/,
];
const CHECKOUT_PATH =
  /(^|[/_.-])(checkout|checkouts|payment|payments|pay|billing|purchase|place-?order|order-?review|subscribe|donate|buy|gp\/buy)([/_.?-]|$)/i;

const MONEY_NAME =
  /\b(pay( now| securely| with| \$|€|£)?|place (your |my )?order|complete (my |your )?(purchase|order|payment|checkout|booking)|confirm (and pay|purchase|order|payment|booking|subscription)|submit (order|payment)|buy now|buy it now|buy with|1-click|one-click|purchase|make (a )?payment|send (money|payment)|donate( now)?|start (my |your )?(paid )?(subscription|membership)|upgrade now|confirm upgrade|add funds|top ?up|transfer (money|funds)|authori[sz]e payment)\b/i;
const MONEY_EXACT = /^(pay|buy|order now|checkout and pay)$/i;
const PEOPLE_NAME =
  /\b(send|send now|reply( all)?|forward|post( comment| reply| message)?|tweet|comment|publish|submit (comment|review|reply)|message|invite|share)\b/i;
const SELF_SEND =
  /\b(send|resend|share)( me)?( a| the| new)? (code|link|verification|otp|reset|magic link|login link|email code|sms code|again)\b|^resend\b|\bshare (screen|link)\b/i;
/**
 * Controls that verifiably commit nothing. On a recognized
 * money or message surface every other commit control pays or sends.
 */
const NON_COMMIT = /^(cancel|close|back|go back|dismiss|×|✕|x)$/i;
const SELECTION_ROLES = new Set([
  "checkbox",
  "radio",
  "switch",
  "option",
  "tab",
  "combobox",
  "textbox",
  "treeitem",
  "row",
  "gridcell",
  "listitem",
  "menuitemradio",
  "menuitemcheckbox",
]);

/** Frames that only show content or a captcha (video, maps, challenges), never what a form commits. */
const EMBED_FRAME_HOSTS =
  "youtube\\.com|youtube-nocookie\\.com|vimeo\\.com|loom\\.com|wistia\\.com|wistia\\.net|recaptcha\\.net|hcaptcha\\.com|challenges\\.cloudflare\\.com";

const PAYMENT_FRAME_HOSTS =
  "js\\.stripe\\.com|checkout\\.stripe\\.com|hooks\\.stripe\\.com|braintreegateway\\.com|paypal\\.com|paypalobjects\\.com|adyen\\.com|checkout\\.com|squareup\\.com|squareupsandbox\\.com|squarecdn\\.com|authorize\\.net|recurly\\.com|chargebee\\.com|klarna\\.com|affirm\\.com|pay\\.google\\.com|shop\\.app|payments\\.amazon|paddle\\.com|cardinalcommerce\\.com";

const asText = (value: unknown, max: number): string =>
  typeof value === "string" ? value.replaceAll(/\s+/g, " ").trim().slice(0, max) : "";

const strings = (value: unknown, max: number, each: number): ReadonlyArray<string> =>
  Array.isArray(value)
    ? value
        .map((entry) => asText(entry, each))
        .filter((entry) => entry.length > 0)
        .slice(0, max)
    : [];

/** The probe result as the page returned it, checked field by field; anything else is no probe. */
export const decodeProbe = (raw: unknown): PageProbe | null => {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.url !== "string") return null;
  const target = value.target as Record<string, unknown> | null | undefined;
  return {
    url: value.url.slice(0, 4_096),
    checkout: strings(value.checkout, 16, 64),
    compose: strings(value.compose, 16, 64),
    target:
      typeof target === "object" && target !== null
        ? {
            tag: asText(target.tag, 32).toLowerCase(),
            role: asText(target.role, 32).toLowerCase(),
            type: asText(target.type, 32).toLowerCase(),
            name: asText(target.name, 200),
            href: typeof target.href === "string" ? target.href.slice(0, 2_048) : null,
            link: typeof target.link === "string" ? target.link.slice(0, 4_096) : null,
            formAction:
              typeof target.formAction === "string" ? target.formAction.slice(0, 4_096) : null,
            formMethod:
              typeof target.formMethod === "string" ? asText(target.formMethod, 16) : null,
            editable: target.editable === true,
            multiline: target.multiline === true,
            submit: target.submit === true,
            inForm: target.inForm === true,
            frame: target.frame === true,
            dialog: typeof target.dialog === "string" ? asText(target.dialog, 200) : null,
            messageField: target.messageField === true,
            recipientField: target.recipientField === true,
            framed: target.framed === true,
            closedRoot: target.closedRoot === true,
            scope:
              target.scope === "form" ||
              target.scope === "dialog" ||
              target.scope === "composer" ||
              target.scope === "checkout"
                ? target.scope
                : null,
            scopeMessage: target.scopeMessage === true,
            scopeMoney: target.scopeMoney === true,
            scopeOpaqueFrames:
              typeof target.scopeOpaqueFrames === "number" ? target.scopeOpaqueFrames : 0,
            scopeAmounts: strings(target.scopeAmounts, 20, 64),
            toggle: target.toggle === true,
            inSearch: target.inSearch === true,
            stepper: target.stepper === true,
          }
        : null,
    recipients: strings(value.recipients, 50, 320),
    body: typeof value.body === "string" ? value.body.slice(0, 20_000) : null,
    amount: typeof value.amount === "string" ? asText(value.amount, 64) : null,
    timeOrigin: typeof value.timeOrigin === "number" ? value.timeOrigin : undefined,
    moneyEvidence: typeof value.moneyEvidence === "number" ? value.moneyEvidence : undefined,
  };
};

const parseUrl = (url: string) => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed : null;
  } catch {
    return null;
  }
};

/** The page's origin when it is a web page, for the action's target and site-scoped grants. */
export const originOf = (url: string | null | undefined): string | null =>
  url === null || url === undefined ? null : (parseUrl(url)?.origin ?? null);

const isMessageHost = (url: URL) =>
  MESSAGE_HOSTS.some((host) => host.test(url.hostname)) ||
  MESSAGE_PATHS.some(([host, path]) => host.test(url.hostname) && path.test(url.pathname));

const isCheckoutUrl = (url: URL) =>
  CHECKOUT_HOSTS.some((host) => host.test(url.hostname)) ||
  CHECKOUT_PATH.test(url.pathname) ||
  /\/checkouts?\//i.test(url.pathname);

/**
 * `checkout` and `compose`: the page itself is a checkout (URL or payment fields) or shows a
 * message composer (DOM). `moneySite` and `messageSite`: the site can spend money or send
 * messages (known hosts, site skills), which gates scripts and dialogs but not ordinary clicks.
 */
export interface PageSurface {
  readonly checkout: boolean;
  readonly compose: boolean;
  readonly moneySite: boolean;
  readonly messageSite: boolean;
  readonly messageControls: ReadonlyArray<string>;
  readonly moneyControls: ReadonlyArray<string>;
}

/** Whether the page is a checkout or a composer, from its URL, its DOM and site skills. */
const surfaceOf = (
  url: string | null,
  probe: PageProbe | null,
  site: SiteCapability,
  frameUrls: ReadonlyArray<string> = [],
): PageSurface => {
  const parsed = [url, ...frameUrls].flatMap((candidate) => {
    const valid = candidate === null ? null : parseUrl(candidate);
    return valid === null ? [] : [valid];
  });
  const checkoutUrl = parsed.some(isCheckoutUrl);
  const messageHost = parsed.some(isMessageHost);
  return {
    checkout: checkoutUrl || (probe?.checkout.length ?? 0) > 0,
    compose: (probe?.compose.length ?? 0) > 0,
    moneySite: site.money || checkoutUrl,
    messageSite: site.people || messageHost,
    messageControls: (site.messageControls ?? []).map(normalizedName),
    moneyControls: (site.moneyControls ?? []).map(normalizedName),
  };
};

/**
 * Whether the operation could commit what its scope holds: a click on a commit-capable control
 * that is not an explicit non-commit, a toggle or search, or a key that sends, submits or
 * activates one. Only these refuse over content nothing can read.
 */
export const couldCommit = (
  operation: "click" | "press",
  input: Readonly<Record<string, unknown>>,
  target: ProbedTarget | null,
): boolean => {
  if (target === null) return true;
  const activates = (control: ProbedTarget) =>
    namesMoney(control.name) || namesMessage(control.name) || commits(control);
  if (operation === "click") return input.button !== "right" && activates(target);
  const chord = pressedChord(input);
  if (chord === null) return false;
  const enter = chord.key === "Enter" || chord.key === "NumpadEnter";
  if (isNewline(chord, target)) return false;
  if (SEND_CHORD_KEYS.has(chordKey(chord)) || (enter && chord.modifiers.length > 0)) return true;
  if (!ACTIVATION_KEYS.has(chord.key)) return false;
  if (!target.editable) return activates(target);
  return (
    enter &&
    target.inSearch !== true &&
    (target.inForm || target.messageField || (target.scope ?? null) !== null)
  );
};

/** The address is on the message-site list, so the probe treats unlabelled multiline editors as bodies. */
export const isMessageSurfaceUrl = (url: string): boolean => {
  const parsed = parseUrl(url);
  return parsed !== null && isMessageHost(parsed);
};

/** A money or message surface, where what the walker cannot read refuses instead of running. */
export const isProtectedSurface = (
  url: string | null,
  probe: PageProbe | null,
  site: SiteCapability,
  frameUrls: ReadonlyArray<string> = [],
): boolean => {
  const surface = surfaceOf(url, probe, site, frameUrls);
  return surface.checkout || surface.compose || surface.moneySite || surface.messageSite;
};

const normalizedName = (name: string) => name.replaceAll(/\s+/g, " ").trim().toLowerCase();

interface ControlTraits {
  readonly tag: string;
  readonly role: string;
  readonly type: string;
  readonly name: string;
  readonly href: string | null;
  readonly submit: boolean;
  readonly editable: boolean;
  readonly toggle?: boolean | undefined;
  readonly inSearch?: boolean | undefined;
  readonly stepper?: boolean | undefined;
}

/**
 * Guarantee 4's commit-capable test with its non-commit exclusions, shared by classification and
 * the probe's scope discovery: PROBE_SOURCE embeds this function's own source, so it reads nothing
 * from module scope and takes the non-commit names and selection roles as arguments.
 */
/**
 * The one normalization every amount reading shares: NFKC, \p{Nd} digits to ASCII, locale
 * separators to the parser's model, bidi marks dropped. PROBE_SOURCE embeds its source, so it
 * reads nothing from module scope.
 */
export function normalizeNumerals(text: string): string {
  const normal = text.normalize("NFKC");
  if (/^[\x20-\x7e]*$/.test(normal)) return normal;
  const isDigit = (codePoint: number) => /\p{Nd}/u.test(String.fromCodePoint(codePoint));
  let out = "";
  for (const char of normal) {
    const codePoint = char.codePointAt(0)!;
    if (/[\u200e\u200f\u061c\u2066-\u2069]/.test(char)) continue;
    if (codePoint > 0x7f && isDigit(codePoint)) {
      let below = 0;
      while (below < 60 && isDigit(codePoint - below - 1)) below += 1;
      out += String(below % 10);
      continue;
    }
    if (char === "\u066b") out += ".";
    else if (char === "\u066c") out += ",";
    else if (/[\u00a0\u202f\u2009\u2007]/.test(char)) out += " ";
    else if (/[\u2019\u02bc\u2032]/.test(char)) out += "'";
    else out += char;
  }
  return out;
}

function commitsAsControl(
  control: ControlTraits,
  nonCommit: RegExp,
  selectionRoles: ReadonlySet<string>,
): boolean {
  if (control.editable || selectionRoles.has(control.role)) return false;
  if (
    nonCommit.test(control.name.trim()) ||
    control.toggle === true ||
    control.inSearch === true ||
    control.stepper === true
  )
    return false;
  const href =
    control.href === null || control.role === "button" ? "" : control.href.trim().toLowerCase();
  const navigates = href.length > 0 && !href.startsWith("javascript:") && !/^[^#]*#\/?$/.test(href);
  return (
    control.submit ||
    control.role === "button" ||
    control.role === "menuitem" ||
    control.tag === "button" ||
    (control.tag === "input" && ["submit", "button", "image"].includes(control.type)) ||
    (control.tag === "a" && !navigates)
  );
}

const commits = (control: ControlTraits) => commitsAsControl(control, NON_COMMIT, SELECTION_ROLES);

const namesMoney = (name: string) => MONEY_NAME.test(name) || MONEY_EXACT.test(name.trim());
const namesMessage = (name: string) => PEOPLE_NAME.test(name) && !SELF_SEND.test(name);

type Verdict = { readonly risk: RiskClass; readonly why: string };
const INPUT: Verdict = { risk: "input", why: "ordinary page input" };

/** A pointer commit on the element the pointer is on. */
/**
 * A target the page's own DOM cannot vouch for (unidentified, a frame, a closed shadow root) on a
 * site that can pay or send counts as paying or sending.
 */
const failClosed = (surface: PageSurface): Verdict | null =>
  surface.checkout || surface.moneySite
    ? { risk: "money", why: "an unidentified or framed control on a site that can spend money" }
    : surface.compose || surface.messageSite
      ? { risk: "people", why: "an unidentified or framed control on a site that sends messages" }
      : null;

const unvouched = (target: ProbedTarget | null) =>
  target === null || target.frame || target.framed === true || target.closedRoot === true;

/**
 * Guarantee 4's money step, which runs before any message verdict: on a money surface every commit
 * pays unless the site's skills name its money controls (then only those do); elsewhere money
 * evidence in the commit scope decides.
 */
const moneyVerdict = (
  target: ProbedTarget | null,
  surface: PageSurface,
  what: string,
  commits: boolean,
): Verdict | null => {
  if (!commits || surface.moneyControls.length > 0) return null;
  if (surface.moneySite || surface.checkout)
    return { risk: "money", why: `${what} on a surface that handles payments` };
  if (target?.scopeMoney === true)
    return { risk: "money", why: `${what} where the form shows an amount or payment fields` };
  return null;
};

const classifyActivation = (target: ProbedTarget | null, surface: PageSurface): Verdict => {
  if (target === null || target.frame) return failClosed(surface) ?? INPUT;
  if (unvouched(target)) {
    const closed = failClosed(surface);
    if (closed !== null) return closed;
  }
  if (target.editable || SELECTION_ROLES.has(target.role)) return INPUT;
  const name = target.name;
  if (surface.moneyControls.includes(normalizedName(name)))
    return { risk: "money", why: `the site names "${name}" as paying` };
  if (name.length > 0 && namesMoney(name)) return { risk: "money", why: `"${name}" spends money` };
  const money = moneyVerdict(target, surface, "a commit control", commits(target));
  if (money !== null) return money;
  if (surface.messageControls.includes(normalizedName(name)))
    return { risk: "people", why: `the site names "${name}" as sending` };
  if (name.length > 0 && namesMessage(name))
    return { risk: "people", why: `"${name}" sends a message` };
  if (!commits(target)) return INPUT;
  if (target.scopeMessage === true)
    return { risk: "people", why: "a commit control in a message form" };
  return INPUT;
};

const ACTIVATION_KEYS = new Set(["Enter", "NumpadEnter", "Space"]);

/** Send shortcuts every mail and chat app shares; sites add their own through site skills. */
const SEND_CHORDS = [
  "Control+Enter",
  "Meta+Enter",
  "Control+NumpadEnter",
  "Meta+NumpadEnter",
  "Alt+s",
];

/** Send shortcuts of known apps, by host. */
const SITE_SEND_CHORDS: ReadonlyArray<readonly [RegExp, ReadonlyArray<string>]> = [
  [/^mail\.google\.com$/, ["Control+Shift+Enter", "Meta+Shift+Enter"]],
  [/^outlook\.(live|office|office365)\.com$/, ["Control+Shift+Enter"]],
  [/^teams\.(microsoft|live)\.com$/, ["Control+Shift+Enter"]],
];

const chordKey = (chord: KeyChord) =>
  [...chord.modifiers, chord.key.length === 1 ? chord.key.toLowerCase() : chord.key].join("+");

const SEND_CHORD_KEYS = new Set(
  SEND_CHORDS.map((spelled) => canonicalKeyChord(spelled)).flatMap((chord) =>
    chord === null ? [] : [chordKey(chord)],
  ),
);

/** The pressed chord, or null when the input names no single key. */
export const pressedChord = (input: Readonly<Record<string, unknown>>): KeyChord | null =>
  canonicalKeyChord(
    String(input.key ?? ""),
    Array.isArray(input.modifiers) ? (input.modifiers as ReadonlyArray<string>) : [],
  );

const isSendChord = (chord: KeyChord, url: string | null, site: SiteCapability) => {
  const key = chordKey(chord);
  if (SEND_CHORD_KEYS.has(key)) return true;
  const host = url === null ? "" : (parseUrl(url)?.hostname ?? "");
  const extra = [
    ...(site.sendShortcuts ?? []),
    ...SITE_SEND_CHORDS.filter(([pattern]) => pattern.test(host)).flatMap(([, chords]) => chords),
  ];
  return extra.some((spelled) => {
    const parsed = canonicalKeyChord(spelled);
    return parsed !== null && chordKey(parsed) === key;
  });
};

/** Shift+Enter in a multiline field adds a line in Slack, Gmail and chat editors; it sends nothing. */
const isNewline = (chord: KeyChord, target: ProbedTarget) =>
  target.multiline &&
  (chord.key === "Enter" || chord.key === "NumpadEnter") &&
  chord.modifiers.length === 1 &&
  chord.modifiers[0] === "Shift";

const classifyPress = (
  chord: KeyChord | null,
  target: ProbedTarget | null,
  surface: PageSurface,
  url: string | null,
  site: SiteCapability,
): Verdict => {
  if (chord === null) return INPUT;
  if (isSendChord(chord, url, site)) {
    const money = moneyVerdict(target, surface, "a submit shortcut", true);
    if (money !== null) return money;
    if (surface.compose || surface.messageSite || target?.messageField === true)
      return { risk: "people", why: "a send shortcut in a message app" };
    if (target === null || target.frame || !target.editable)
      return classifyActivation(target, surface);
    return INPUT;
  }
  if (!ACTIVATION_KEYS.has(chord.key)) return INPUT;
  if (unvouched(target)) {
    const closed = failClosed(surface);
    if (closed !== null) return closed;
  }
  const enter = chord.key === "Enter" || chord.key === "NumpadEnter";
  if (target === null || target.frame) return classifyActivation(null, surface);
  if (!target.editable) return classifyActivation(target, surface);
  if (!enter || target.inSearch || isNewline(chord, target)) return INPUT;
  const money = moneyVerdict(target, surface, "Enter in a field", target.inForm);
  if (money !== null) return money;
  if (target.messageField) return { risk: "people", why: "Enter in a message field can send it" };
  if (target.scopeMessage === true) return { risk: "people", why: "Enter in a message form" };
  return INPUT;
};

const classifyDialog = (accept: boolean, message: string, surface: PageSurface): Verdict => {
  if (!accept) return INPUT;
  if (namesMoney(message)) return { risk: "money", why: "the dialog confirms a payment" };
  if (surface.checkout || surface.moneySite)
    return { risk: "money", why: "a dialog accept on a checkout" };
  if (namesMessage(message)) return { risk: "people", why: "the dialog confirms a message" };
  if (surface.compose || surface.messageSite)
    return { risk: "people", why: "a dialog accept in a composer" };
  return INPUT;
};

/**
 * `browser_script_write`: Wheelhouse cannot tell an edit from
 * a send or a payment in arbitrary JavaScript, so it does not try. On a host Will listed under
 * Scripts allowed the script is an edit; anywhere else it is asked about every time.
 */
const classifyScriptWrite = (scriptsAllowed: boolean): Verdict =>
  scriptsAllowed
    ? { risk: "submit", why: "a page script on a host on the Scripts allowed list" }
    : { risk: "destructive", why: "a page script; scripts ask each time outside Scripts allowed" };

const RISK_FREE: Readonly<Partial<Record<PageOperation, RiskClass>>> = {
  status: "read",
  evaluate: "read",
  snapshot: "read",
  waitFor: "read",
  recordingStart: "read",
  recordingStop: "read",
  navigate: "navigate",
  open: "navigate",
  type: "input",
  hover: "input",
  select: "input",
  drag: "input",
  upload: "input",
  scroll: "input",
  close: "input",
  resize: "input",
  setColorScheme: "input",
};

const CURRENCY: Readonly<Record<string, string>> = { $: "USD", "€": "EUR", "£": "GBP" };

const UNPARSED_AMOUNT = / \(unparsed\)$/;

/**
 * The preview amount: a field's parsed "CODE value" (or "symbol value") as the probe bound it, or a
 * page total in a symbol form. An unparsed field amount has none; its raw text goes in the summary.
 */
const amountOf = (raw: string | null): ActionPreview["amount"] => {
  if (raw === null || UNPARSED_AMOUNT.test(raw)) return null;
  const text = normalizeNumerals(raw);
  const field = /^(\S{1,8}) (-?\d+(?:\.\d+)?)$/.exec(text);
  if (field !== null) return { value: Number(field[2]), currency: field[1]!, payee: null };
  const match = /([$€£])\s?(\d+(?:[.,]\d{1,2})?)(?![\d.,])/.exec(text);
  if (match === null) return null;
  const value = Number(match[2]!.replace(",", "."));
  return Number.isFinite(value) ? { value, currency: CURRENCY[match[1]!]!, payee: null } : null;
};

const describe = (
  operation: PageOperation,
  input: Readonly<Record<string, unknown>>,
  probe: PageProbe | null,
  host: string,
  dialogMessage: string,
) => {
  const where = host.length > 0 ? ` on ${host}` : "";
  const name = probe?.target?.name ?? "";
  switch (operation) {
    case "click":
      return name.length > 0 ? `Click "${name}"${where}` : `Click a control${where}`;
    case "press":
      return `Press ${String(input.key ?? "a key")}${name.length > 0 ? ` on "${name}"` : ""}${where}`;
    case "dialog":
      return `Accept the page's dialog${where}: "${dialogMessage}"`;
    case "scriptWrite":
      return `Run a page script${where}`;
    default:
      return `${operation}${where}`;
  }
};

const fingerprintOf = (url: string | null, probe: PageProbe | null, dialogMessage: string) => {
  const parsed = url === null ? null : parseUrl(url);
  return JSON.stringify({
    page: parsed === null ? url : parsed.href,
    target:
      probe?.target === null || probe?.target === undefined
        ? null
        : [
            probe.target.tag,
            probe.target.role,
            probe.target.type,
            probe.target.name,
            probe.target.dialog,
            probe.target.link,
            probe.target.formAction,
            probe.target.formMethod,
          ],
    recipients: [...(probe?.recipients ?? [])].sort(),
    body: probe?.body ?? null,
    amount: probe?.amount ?? null,
    dialog: dialogMessage,
  });
};

export interface ClassifyInput {
  readonly operation: PageOperation;
  readonly input: Readonly<Record<string, unknown>>;
  readonly url: string | null;
  readonly probe: PageProbe | null;
  readonly site: SiteCapability;
  readonly dialogMessage?: string | undefined;
  /** `scriptWrite` only: the page's host is on Will's scripts-allowed list. */
  readonly scriptsAllowed?: boolean | undefined;
  /** Addresses of the frames between the top document and the target. */
  readonly frameUrls?: ReadonlyArray<string> | undefined;
}

/**
 * The risk a page operation runs under, with the preview Will approves and the fingerprint the
 * action is bound to. Money and messages carry both; everything else carries neither.
 */
export const classifyPageAction = (spec: ClassifyInput): PageClassification => {
  const fixed = RISK_FREE[spec.operation];
  if (fixed !== undefined)
    return { risk: fixed, why: "", recipient: null, preview: null, fingerprint: null };
  const url = spec.probe?.url ?? spec.url;
  const surface = surfaceOf(url, spec.probe, spec.site, spec.frameUrls ?? []);
  const dialogMessage = asText(spec.dialogMessage ?? "", 512);
  const verdict =
    spec.operation === "click"
      ? spec.input.button === "right"
        ? INPUT
        : classifyActivation(spec.probe?.target ?? null, surface)
      : spec.operation === "press"
        ? classifyPress(
            pressedChord(spec.input),
            spec.probe?.target ?? null,
            surface,
            url,
            spec.site,
          )
        : spec.operation === "dialog"
          ? classifyDialog(spec.input.accept === true, dialogMessage, surface)
          : classifyScriptWrite(spec.scriptsAllowed === true);
  const bound = verdict.risk === "money" || verdict.risk === "people";
  if (!bound && spec.operation !== "scriptWrite")
    return {
      risk: verdict.risk,
      why: verdict.why,
      recipient: null,
      preview: null,
      fingerprint: null,
    };
  const parsed = url === null ? null : parseUrl(url);
  const host = parsed?.host ?? "";
  const expression =
    spec.operation === "scriptWrite" && typeof spec.input.expression === "string"
      ? spec.input.expression
      : null;
  const body = expression ?? (verdict.risk === "people" ? (spec.probe?.body ?? null) : null);
  const rawAmount =
    verdict.risk === "money" && UNPARSED_AMOUNT.test(spec.probe?.amount ?? "")
      ? `; ${(spec.probe?.amount ?? "").includes(", ") ? "amounts" : "amount"} ${spec.probe?.amount ?? ""}`
      : "";
  const summary = `${describe(spec.operation, spec.input, spec.probe, host, dialogMessage)} (${verdict.why})${rawAmount}`;
  return {
    risk: verdict.risk,
    why: verdict.why,
    recipient: verdict.risk === "people" ? "unknown" : null,
    preview: {
      summary: summary.slice(0, 512),
      recipients: verdict.risk === "people" ? [...(spec.probe?.recipients ?? [])] : [],
      body: body === null ? null : body.slice(0, 20_000),
      amount:
        verdict.risk === "money" && spec.operation !== "scriptWrite"
          ? amountOf(spec.probe?.amount ?? spec.probe?.target?.name ?? null)
          : null,
      target: parsed === null ? null : `${parsed.origin}${parsed.pathname}`.slice(0, 2_048),
    },
    fingerprint: fingerprintOf(url, spec.probe, dialogMessage),
  };
};

/**
 * The page-side probe as a function source: read-only DOM reads, no events, no writes. `spec`
 * picks the element: the element at a point (through open shadow roots), or the focused element.
 * The activation guard calls it in the page too, so the check and the commit read the same thing.
 */
export const PROBE_SOURCE = `function (spec) {
  const squash = (value) => String(value == null ? "" : value).replace(/\\s+/g, " ").trim();
  const deep = (root, pick) => { let el = pick(root); while (el && el.shadowRoot && pick(el.shadowRoot) && pick(el.shadowRoot) !== el) el = pick(el.shadowRoot); return el; };
  let picked = arguments.length > 1 ? arguments[1] : null;
  try {
    if (picked !== null) {}
    else if (spec.kind === "point") picked = deep(document, (root) => root.elementFromPoint(spec.x, spec.y));
    else if (spec.kind === "focus") { picked = deep(document, (root) => root.activeElement); if (picked === document.body || picked === document.documentElement) picked = null; }
  } catch (error) { picked = null; }
  const roots = [];
  const frameOf = new Map();
  const addRoots = (root) => {
    roots.push(root);
    for (const el of root.querySelectorAll("*")) {
      if (el.shadowRoot) addRoots(el.shadowRoot);
      if (el.tagName !== "IFRAME" && el.tagName !== "FRAME") continue;
      let inner = null;
      try { inner = el.contentDocument; } catch (error) { inner = null; }
      if (inner && inner.documentElement) { frameOf.set(inner, el); addRoots(inner); }
    }
  };
  addRoots(document);
  const all = (selector) => roots.flatMap((root) => Array.from(root.querySelectorAll(selector)));
  const hostOf = (root) => root.host || frameOf.get(root) || null;
  const parentOf = (node) => node.parentElement || (node.parentNode ? hostOf(node.parentNode) : null);
  const within = (outer, el) => { for (let node = el; node; node = parentOf(node)) if (node === outer) return true; return false; };
  const closestUp = (el, selector) => {
    for (let node = el; node; ) {
      const hit = node.closest ? node.closest(selector) : null;
      if (hit) return hit;
      const root = node.getRootNode ? node.getRootNode() : null;
      node = root && root !== node ? hostOf(root) : null;
    }
    return null;
  };
  const isTop = (node) => node === document.documentElement;
  const holdersOf = (elements) => { const holders = new Set(); for (const el of elements) for (let node = el; node; node = parentOf(node)) { if (holders.has(node)) break; holders.add(node); } return holders; };
  const CONTROL = "button,a[href],a[role],input,select,textarea,summary,label,[role=button],[role=link],[role=menuitem],[role=tab],[role=checkbox],[role=radio],[role=switch],[role=option],[role=textbox],[role=combobox],[contenteditable=''],[contenteditable=true],iframe,frame";
  const control = picked && picked.closest ? (picked.closest(CONTROL) || picked) : picked;
  const byId = (el, id) => { const root = el.getRootNode ? el.getRootNode() : document; return typeof root.getElementById === "function" ? root.getElementById(id) : document.getElementById(id); };
  const labelled = (el) => { const ids = (el.getAttribute("aria-labelledby") || "").split(/\\s+/).filter(Boolean); return ids.map((id) => { const node = byId(el, id); return node ? node.textContent : ""; }).join(" "); };
  const labelText = new Map();
  for (const label of all("label")) { const labelled = label.control; if (labelled) labelText.set(labelled, [labelText.get(labelled), label.textContent].filter(Boolean).join(" ")); }
  const labelsOf = (el) => labelText.get(el) || "";
  const nameOf = (el, layoutFree) => squash(el.getAttribute("aria-label") || labelled(el) || labelsOf(el) || (el.tagName === "INPUT" ? (el.value || el.getAttribute("alt") || "") : "") || (layoutFree ? "" : el.innerText) || el.textContent || el.getAttribute("title") || el.getAttribute("alt") || "").slice(0, 200);
  const implicitRole = (el) => { const tag = el.tagName.toLowerCase(); const type = (el.getAttribute("type") || "").toLowerCase(); if (tag === "button" || (tag === "input" && ["submit", "button", "image", "reset"].includes(type))) return "button"; if (tag === "a" && el.hasAttribute("href")) return "link"; if (tag === "textarea" || (tag === "input" && !["checkbox", "radio", "range", "color", "file", "hidden"].includes(type))) return "textbox"; if (tag === "input" && type === "checkbox") return "checkbox"; if (tag === "input" && type === "radio") return "radio"; if (tag === "select") return "combobox"; if (el.isContentEditable) return "textbox"; return ""; };
  const NON_COMMIT = ${NON_COMMIT.toString()};
  const SELECTION_ROLES = new Set(${JSON.stringify([...SELECTION_ROLES])});
  const commitsAsControl = ${commitsAsControl.toString()};
  const normalizeNumerals = ${normalizeNumerals.toString()};
  const COMMIT_CANDIDATE = "button,[role=button],[role=menuitem],input[type=submit],input[type=button],input[type=image],a";
  const formOf = (el) => el.form || closestUp(el, "form");
  const STEPPER_NAME = /^(increase|decrease|increment|decrement)( value)?$|^(up|down|plus|minus|\\+|-|−|▲|▼|▴|▾|⌃|⌄)?$/i;
  const NUMBER_FIELD = "input[type=number],[role=spinbutton]";
  const isStepper = (el, name) => {
    if (!STEPPER_NAME.test(name) || el.matches(NUMBER_FIELD) || !el.matches("button,[role=button]")) return false;
    for (let node = parentOf(el), depth = 0; node && depth < 3 && !isTop(node); node = parentOf(node), depth += 1)
      if (node.querySelector(NUMBER_FIELD)) return node.querySelectorAll("button,[role=button]").length <= 2;
    return false;
  };
  const describeControl = (el, layoutFree) => {
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute("type") || (tag === "button" ? "submit" : "")).toLowerCase();
    const form = formOf(el);
    const name = nameOf(el, layoutFree);
    return {
      tag, type,
      role: squash(el.getAttribute("role") || implicitRole(el)).toLowerCase(),
      name,
      href: tag === "a" ? el.getAttribute("href") : null,
      submit: !!form && ((tag === "button" && type === "submit") || (tag === "input" && (type === "submit" || type === "image"))),
      editable: !!(el.isContentEditable || tag === "textarea" || tag === "select" || (tag === "input" && !["submit", "button", "image", "reset", "checkbox", "radio"].includes(type))),
      toggle: el.hasAttribute("aria-pressed") || !!closestUp(el, "[role=toolbar]"),
      inSearch: !!closestUp(el, "[role=search],search") || (form ? isSearchForm(form) : isSearchField(el)),
      stepper: isStepper(el, name),
    };
  };
  const DIALOG = "dialog,[role=dialog],[role=alertdialog]";
  const nearestHolder = (el, holders, bodyCounts) => { for (let node = el; node && !isTop(node) && (bodyCounts || node !== document.body); node = parentOf(node)) if (holders.has(node)) return node; return null; };
  const isPaymentFrame = (frame) => /^https:\\/\\/([a-z0-9-]+\\.)*(${PAYMENT_FRAME_HOSTS})(\\/|:|$)/i.test(frame.src || "");
  const isEmbedFrame = (frame) => {
    let url = null;
    try { url = new URL(frame.src || "", location.href); } catch (error) { return false; }
    if (url.protocol !== "https:") return false;
    if (/(^|\\.)(${EMBED_FRAME_HOSTS})$/i.test(url.hostname)) return true;
    return url.hostname === "maps.google.com" || (/^(www\\.)?google\\.com$/i.test(url.hostname) && /^\\/(maps|recaptcha)(\\/|$)/.test(url.pathname));
  };
  const compose = [];
  const fieldLabels = new Map();
  const fieldLabel = (el) => {
    let label = fieldLabels.get(el);
    if (label === undefined) { label = squash([el.getAttribute("aria-label"), el.getAttribute("placeholder"), el.getAttribute("name"), el.getAttribute("data-placeholder"), labelled(el), labelsOf(el)].join(" ")); fieldLabels.set(el, label); }
    return label;
  };
  const SINGLE_LINE_TYPES = ["", "text", "email", "url", "tel"];
  const singleLineBodies = all("input:not([role])").filter((el) => SINGLE_LINE_TYPES.includes((el.getAttribute("type") || "").toLowerCase()) && !/search|find|filter|subject/i.test(fieldLabel(el)) && /\\b(message|reply|comment|chat|sms|tweet|compose)/i.test(fieldLabel(el)));
  const labelledBodies = [...all("textarea,[contenteditable=''],[contenteditable=true],[role=textbox]").filter((el) => !/search|find|filter/i.test(fieldLabel(el)) && /message|reply|compose|comment|post|tweet|chat|sms|mail|body|write/i.test(fieldLabel(el))), ...singleLineBodies];
  const hint = spec && spec.hint ? spec.hint : {};
  const messageSurface = hint.message === true || labelledBodies.length > 0;
  const isMultiline = (el) => el.tagName === "TEXTAREA" || el.isContentEditable || (el.tagName !== "INPUT" && el.getAttribute("role") === "textbox" && el.getAttribute("aria-multiline") !== "false");
  const inferredBodies = messageSurface ? all("textarea,[contenteditable]:not([contenteditable=false]),[role=textbox]").filter((el) => isMultiline(el) && !labelledBodies.includes(el) && !/search|subject|title|filter|signature/i.test(fieldLabel(el)) && !closestUp(el, "[role=search],search")) : [];
  const messageFields = [...labelledBodies, ...inferredBodies];
  if (messageFields.length) compose.push("message-field");
  const recipientFields = all("input,[role=combobox],[role=textbox]").filter((el) => /^(to|cc|bcc|recipients?)\\b/i.test(fieldLabel(el)) || /^(to|cc|bcc|recipients?)$/i.test(el.getAttribute("name") || ""));
  if (recipientFields.length) compose.push("recipient-field");
  const CURRENCY_CODES = new Set(typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("currency") : ["USD", "EUR", "GBP", "JPY", "CNY"]);
  CURRENCY_CODES.add("RMB");
  CURRENCY_CODES.delete("XXX");
  CURRENCY_CODES.delete("XTS");
  const SYMBOL_CODES = { "$": "USD", "€": "EUR", "£": "GBP" };
  const shippedTokens = globalThis.__wheelhouseCurrencyTokens;
  let tokenIndex = null;
  if (Array.isArray(shippedTokens)) {
    const cached = globalThis.__wheelhouseCurrencyIndex;
    if (cached && cached.source === shippedTokens) tokenIndex = cached.map;
    else { tokenIndex = new Map(shippedTokens); globalThis.__wheelhouseCurrencyIndex = { source: shippedTokens, map: tokenIndex }; }
  }
  const MARK_WORD = /[\\p{L}\\p{M}\\p{Sc}][\\p{L}\\p{M}\\p{Sc}.'\\/]*/gu;
  const markOf = (word, allowSingle) => {
    if (!word) return null;
    if (SYMBOL_CODES[word]) return { mark: word, code: SYMBOL_CODES[word] };
    const single = [...word.replace(/\\.+$/, "")].length === 1 && !/\\p{Sc}/u.test(word);
    if (single && !allowSingle) return null;
    if (tokenIndex !== null) for (const form of [word, word.replace(/\\.+$/, "")]) if (tokenIndex.has(form)) return { mark: form, code: tokenIndex.get(form) };
    if (CURRENCY_CODES.has(word)) return { mark: word, code: word === "RMB" ? "CNY" : word };
    const symbol = /\\p{Sc}/u.exec(word);
    return symbol ? { mark: word, code: null } : null;
  };
  const phraseMark = (first, second) => tokenIndex !== null && first && second && tokenIndex.has(first + " " + second) ? { mark: first + " " + second, code: tokenIndex.get(first + " " + second) } : null;
  const memoSource = tokenIndex || CURRENCY_CODES;
  if (!globalThis.__wheelhouseCurrencyMemo || globalThis.__wheelhouseCurrencyMemo.source !== memoSource || globalThis.__wheelhouseCurrencyMemo.map.size > 50000)
    globalThis.__wheelhouseCurrencyMemo = { source: memoSource, map: new Map() };
  const currencyMemo = globalThis.__wheelhouseCurrencyMemo.map;
  const currencyIn = (text, allowSingle) => {
    if (!text) return null;
    const key = (allowSingle ? "1" : "0") + text;
    if (currencyMemo.has(key)) return currencyMemo.get(key);
    const mark = scanCurrency(text, allowSingle);
    currencyMemo.set(key, mark);
    return mark;
  };
  const scanCurrency = (text, allowSingle) => {
    const normal = normalizeNumerals(text);
    let previous = null;
    for (const found of normal.matchAll(MARK_WORD)) {
      const mark = phraseMark(previous, found[0]) || markOf(found[0], allowSingle);
      if (mark) return mark;
      previous = found[0];
    }
    return null;
  };
  const NUMBER = /[-−(]?\\d(?:(?:[\\d.,']|\\s(?=\\d))*\\d)?\\)?[-−]?/g;
  const TRAILING_WORDS = /(?:([\\p{L}\\p{M}\\p{Sc}][\\p{L}\\p{M}\\p{Sc}.'\\/]*)\\s)?([\\p{L}\\p{M}\\p{Sc}][\\p{L}\\p{M}\\p{Sc}.'\\/]*)(\\s?)$/u;
  const LEADING_WORDS = /^(\\s?)([\\p{L}\\p{M}\\p{Sc}][\\p{L}\\p{M}\\p{Sc}.'\\/]*)(?:\\s([\\p{L}\\p{M}\\p{Sc}][\\p{L}\\p{M}\\p{Sc}.'\\/]*))?/u;
  const markBeside = (text, start, end) => {
    const number = text.slice(start, end);
    const spaced = (gap) => gap !== "" || /[.,']/.test(number);
    const from = Math.max(0, start - 32);
    const before = TRAILING_WORDS.exec(text.slice(from, start));
    if (before) {
      const phrase = phraseMark(before[1], before[2]);
      const mark = phrase || markOf(before[2], spaced(before[3]));
      if (mark) return { mark, raw: text.slice(from + before.index + (phrase ? 0 : before[0].length - before[2].length - before[3].length), end) };
    }
    const after = LEADING_WORDS.exec(text.slice(end, end + 32));
    if (after) {
      const phrase = phraseMark(after[2], after[3]);
      const mark = phrase || markOf(after[2], spaced(after[1]));
      if (mark) return { mark, raw: text.slice(start, end + (phrase ? after[0].length : after[1].length + after[2].length)) };
    }
    return null;
  };
  const amountsIn = (normal) => {
    const found = [];
    for (const match of normal.matchAll(NUMBER)) {
      const beside = markBeside(normal, match.index, match.index + match[0].length);
      if (beside) found.push({ number: match[0], mark: beside.mark, raw: beside.raw });
    }
    return found;
  };
  const showsAmount = (text) => amountsIn(normalizeNumerals(text)).length > 0;
  const amountAnchors = [];
  const currencyTextParents = [];
  for (const root of roots) {
    const start = root.nodeType === 9 ? root.body : root;
    if (!start) continue;
    const walker = (start.ownerDocument || document).createTreeWalker(start, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      const parent = text.parentElement;
      if (!parent || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(parent.tagName) || currencyIn(text.data, true) === null) continue;
      currencyTextParents.push(parent);
      const anchor = [parent, parent.parentElement].find((node) => node && showsAmount(squash(node.textContent)));
      if (anchor) amountAnchors.push(anchor);
    }
  }
  const PAYMENT_FIELD = "input[autocomplete^='cc-'],input[name*='cardnumber' i],input[name*='card_number' i],input[name*='card-number' i],input[name*='cvc' i],input[name*='cvv' i],input[id*='cardnumber' i]";
  const paymentFields = all(PAYMENT_FIELD);
  const paymentFrames = all("iframe[src]").filter(isPaymentFrame);
  const besideText = (el, near) => [el.previousSibling, el.nextSibling].map((node) => !node ? "" : node.nodeType === 3 ? node.data : node.nodeType === 1 && near.has(node) && (node.textContent || "").length <= 8 ? node.textContent : "").join(" ");
  const WRAPPER_STOP_TAGS = new Set(["FORM", "DIALOG", "MAIN", "SECTION", "ARTICLE", "HEADER", "NAV", "FOOTER", "ASIDE", "FIELDSET", "BODY", "HTML"]);
  const stopsWrappers = (node) => WRAPPER_STOP_TAGS.has(node.tagName) || node.getAttribute("role") === "dialog" || node.getAttribute("role") === "alertdialog";
  let currencyNearCache = null;
  const currencyNearSet = () => currencyNearCache || (currencyNearCache = holdersOf(currencyTextParents));
  const wrapperCurrencies = new Map();
  const wrapperCurrency = (node, near) => {
    if (wrapperCurrencies.has(node)) return wrapperCurrencies.get(node);
    const found = !near.has(parentOf(node)) ? null : currencyIn(besideText(node, near), true) || (near.has(node) && node.childElementCount <= 6 ? currencyIn(node.textContent || "", false) : null);
    wrapperCurrencies.set(node, found);
    return found;
  };
  const contextCurrency = (el) => {
    const named = currencyIn([el.getAttribute("aria-label") || "", labelled(el), labelsOf(el), el.getAttribute("placeholder") || "", el.getAttribute("title") || ""].join(" "), false);
    if (named) return named;
    const currencyNear = currencyNearSet();
    for (let node = el, depth = 0; node && depth <= 3; depth += 1) {
      const found = depth === 0 ? (currencyNear.has(parentOf(node)) ? currencyIn(besideText(node, currencyNear), true) : null) : wrapperCurrency(node, currencyNear);
      if (found) return found;
      const up = parentOf(node);
      if (!up || !up.tagName || stopsWrappers(up)) return null;
      node = up;
    }
    return null;
  };
  const fieldValue = (el) => typeof el.value === "string" ? el.value : (el.getAttribute("aria-valuenow") || el.textContent || "");
  const isNumericField = (el, value) => (el.getAttribute("type") || "").toLowerCase() === "number" || /^(decimal|numeric)$/i.test(el.getAttribute("inputmode") || "") || el.getAttribute("role") === "spinbutton" || /\\d/.test(normalizeNumerals(value));
  const fieldCurrency = (el) => {
    const value = fieldValue(el);
    if (!isNumericField(el, value)) return null;
    return currencyIn(value, true) || contextCurrency(el);
  };
  const separatorsOf = (el) => {
    const owner = closestUp(el, "[lang]");
    const lang = owner ? owner.getAttribute("lang") : "";
    if (!lang) return null;
    try {
      const parts = new Intl.NumberFormat(lang).formatToParts(12345.6);
      const part = (type) => (parts.find((entry) => entry.type === type) || { value: "" }).value;
      return { group: normalizeNumerals(part("group")), decimal: normalizeNumerals(part("decimal")) };
    } catch (error) { return null; }
  };
  const digitsOf = (text) => text.replace(/\\D/g, "").replace(/^0+/, "").replace(/0+$/, "");
  const classOf = (text) => "[" + text.replace(/[\\]\\\\^-]/g, "\\\\$&") + "]";
  const parseAmount = (raw, label, separators, machine) => {
    let body = normalizeNumerals(raw).replace(MARK_WORD, (word) => markOf(word, true) ? "" : word).trim();
    if (body === "") return null;
    let negative = false;
    const bracketed = /^\\((.*)\\)$/.exec(body);
    if (bracketed) { negative = true; body = bracketed[1].trim(); }
    if (/^[-−]/.test(body)) { negative = !negative; body = body.slice(1).trim(); }
    if (/[-−]$/.test(body)) { negative = !negative; body = body.slice(0, -1).trim(); }
    const sign = negative ? "-" : "";
    if (/^-?\\d+(\\.\\d+)?$/.test(machine) && digitsOf(machine) === digitsOf(body) && machine.startsWith("-") === negative) return label + " " + machine;
    if (/^\\d+$/.test(body)) return label + " " + sign + body;
    const decimalOnly = /^(\\d+)[.,](\\d{1,2})$/.exec(body);
    if (decimalOnly) return label + " " + sign + decimalOnly[1] + "." + decimalOnly[2];
    if (separators !== null && separators.decimal !== "") {
      const group = separators.group.trim() === "" ? "[\\\\s\\\\u00a0\\\\u202f]" : classOf(separators.group);
      const valid = new RegExp("^(\\\\d{1,3}(?:" + group + "\\\\d{3})*|\\\\d+)(?:" + classOf(separators.decimal) + "(\\\\d+))?$").exec(body);
      if (valid) return label + " " + sign + valid[1].replace(new RegExp(group, "g"), "") + (valid[2] ? "." + valid[2] : "");
    }
    return squash(raw) + " " + label + " (unparsed)";
  };
  const fieldAmount = (el) => {
    const currency = fieldCurrency(el);
    if (currency === null) return null;
    return parseAmount(squash(fieldValue(el)), (currency.code || currency.mark).slice(0, 8), separatorsOf(el), (el.getAttribute("aria-valuenow") || "").trim());
  };
  const TOTAL_WORD = /(order total|grand total|total due|amount due|you(?:'ll)? pay|gesamtsumme|gesamtbetrag|endbetrag|zu zahlen|montant total|montant à régler|à payer|importe total|totale|totaal|do zapłaty|razem|celkem|yhteensä|totalt|i alt|итого|к оплате|всего|toplam|合計|合计|总计|총액|합계|المجموع|الإجمالي|total)/iu;
  const totalIn = (node) => {
    if (!node) return null;
    const text = normalizeNumerals(textOf(node).slice(0, 200000));
    const word = TOTAL_WORD.exec(text);
    if (!word) return null;
    const window = text.slice(word.index + word[0].length, word.index + word[0].length + 60);
    const found = amountsIn(window)[0];
    return found ? parseAmount(found.raw, (found.mark.code || found.mark.mark).slice(0, 8), separatorsOf(node), "") : null;
  };
  const onlyAmountIn = (node) => {
    if (!node) return null;
    const distinct = new Map();
    for (const found of amountsIn(normalizeNumerals(textOf(node).slice(0, 200000)))) if (!distinct.has(found.raw)) distinct.set(found.raw, found);
    const amounts = [...distinct.values()];
    if (amounts.length === 0) return null;
    if (amounts.length > 1) return amounts.slice(0, 6).map((found) => found.raw).join(", ") + " (unparsed)";
    return parseAmount(amounts[0].raw, (amounts[0].mark.code || amounts[0].mark.mark).slice(0, 8), separatorsOf(node), "");
  };
  const fieldEvidence = (el) => fieldCurrency(el) !== null;
  const AMOUNT_FIELD_TYPES = ["", "text", "number", "tel"];
  const currencyInputs = all("input,[role=spinbutton]").filter((el) => (el.tagName !== "INPUT" || AMOUNT_FIELD_TYPES.includes((el.getAttribute("type") || "").toLowerCase())) && fieldEvidence(el));
  const moneyEvidence = [...amountAnchors, ...paymentFields, ...paymentFrames, ...currencyInputs];
  const messageEvidence = [...messageFields, ...recipientFields];
  const TEXT_ENTRY_TYPES = ["", "text", "search", "email", "url", "tel", "password", "number"];
  const isTextEntry = (el) => el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && TEXT_ENTRY_TYPES.includes((el.getAttribute("type") || "").toLowerCase()));
  const isSearchField = (el) => el.tagName === "INPUT" && ((el.getAttribute("type") || "").toLowerCase() === "search" || el.getAttribute("role") === "searchbox" || el.getAttribute("name") === "q" || /\\bsearch\\b/i.test(fieldLabel(el)));
  const isSearchForm = (form) => {
    const owned = Array.from(form.elements || []);
    const entries = owned.filter(isTextEntry);
    const holdsEvidence = [...moneyEvidence, ...messageEvidence].some((anchor) => owned.includes(anchor) || within(form, anchor));
    return entries.length > 0 && entries.every(isSearchField) && !holdsEvidence;
  };
  const commitHolders = holdersOf(all(COMMIT_CANDIDATE).filter((el) => commitsAsControl(describeControl(el, true), NON_COMMIT, SELECTION_ROLES)));
  const inPageChrome = (el) => !!closestUp(el, "nav,[role=navigation],[role=banner],[role=contentinfo]") || [closestUp(el, "header,footer")].some((part) => part && !closestUp(parentOf(part), "article,aside,main,section"));
  const containersOf = (evidence, bodyCounts) => Array.from(new Set(evidence.filter((anchor) => !formOf(anchor) && !closestUp(anchor, DIALOG)).map((anchor) => nearestHolder(anchor, commitHolders, bodyCounts)).filter(Boolean)));
  const composerContainers = containersOf(messageEvidence, false);
  const checkoutContainers = containersOf(moneyEvidence.filter((anchor) => !inPageChrome(anchor)), true);
  const scopeOf = (el) => {
    const form = formOf(el);
    if (form) return { kind: "form", element: form };
    const dialog = closestUp(el, DIALOG);
    if (dialog) return { kind: "dialog", element: dialog };
    const holding = [...composerContainers, ...checkoutContainers].filter((container) => within(container, el));
    const innermost = holding.find((container) => !holding.some((other) => other !== container && within(container, other)));
    if (!innermost) return null;
    return { kind: composerContainers.includes(innermost) ? "composer" : "checkout", element: innermost };
  };
  const opaqueFrames = (scope) => all("iframe,frame").filter((frame) => {
    if (frame === control || !within(scope, frame) || isPaymentFrame(frame) || isEmbedFrame(frame)) return false;
    const box = frame.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return false;
    let readable = null;
    try { readable = frame.contentDocument; } catch (error) { readable = null; }
    return readable === null;
  }).length;
  const commitScope = control && control.tagName ? scopeOf(control) : null;
  const ownEdit = spec.omitOwn === true && control && control.tagName ? control : null;
  const isOwnEdit = (el) => ownEdit !== null && (within(ownEdit, el) || within(el, ownEdit));
  if (spec.scope === true) return commitScope ? commitScope.element : null;
  const ownedControls = commitScope && commitScope.kind === "form" ? new Set(Array.from(commitScope.element.elements || [])) : null;
  const inCommitScope = (el) => commitScope !== null && (within(commitScope.element, el) || (ownedControls !== null && ownedControls.has(el)));
  const holds = (list) => list.some(inCommitScope);
  const rootText = (root) => root.nodeType === 9 ? (root.body ? root.body.innerText || "" : "") : Array.from(root.children).map((child) => child.innerText || child.textContent || "").join(" ");
  const textOf = (node) => [node.innerText || node.textContent || "", ...roots.filter((root) => root !== document && within(node, hostOf(root))).map(rootText)].join(" ");
  let target = null;
  if (control && control.tagName) {
    const described = describeControl(control, false);
    if (ownEdit !== null && described.editable) described.name = squash(control.getAttribute("aria-label") || labelled(control) || labelsOf(control) || control.getAttribute("title") || control.getAttribute("placeholder") || "").slice(0, 200);
    const form = formOf(control);
    const dialog = closestUp(control, DIALOG);
    target = {
      tag: described.tag, type: described.type, role: described.role, name: described.name, href: described.href,
      link: typeof control.href === "string" ? control.href : null,
      formAction: form ? String(control.formAction || form.action || "") : null,
      formMethod: form ? String(control.formMethod || form.method || "") : null,
      editable: described.editable,
      multiline: described.tag === "textarea" || (!!control.isContentEditable && control.getAttribute("aria-multiline") !== "false"),
      submit: described.submit,
      inForm: !!form,
      frame: described.tag === "iframe" || described.tag === "frame",
      dialog: dialog ? squash(dialog.getAttribute("aria-label") || labelled(dialog) || "dialog").slice(0, 200) : null,
      messageField: messageFields.some((field) => within(field, control) || within(control, field)),
      recipientField: recipientFields.some((field) => within(field, control)),
      scope: commitScope ? commitScope.kind : null,
      scopeMessage: holds(messageEvidence),
      scopeMoney: holds(moneyEvidence),
      scopeOpaqueFrames: commitScope ? opaqueFrames(commitScope.element) : 0,
      scopeAmounts: currencyInputs.filter((field) => inCommitScope(field) && !isOwnEdit(field)).map(fieldAmount).filter((amount) => amount !== null).slice(0, 20),
      toggle: described.toggle,
      inSearch: described.inSearch,
      stepper: described.stepper,
    };
  }
  const checkout = [];
  if (paymentFields.length) checkout.push("card-field");
  if (paymentFrames.length) checkout.push("payment-frame");
  if (all("apple-pay-button,gpay-button,google-pay-button,[data-testid*='apple-pay' i],[id*='paypal-button' i],[class*='apple-pay-button' i]").length) checkout.push("wallet-button");
  if (all(DIALOG).some((el) => /new message|compose|reply|message|email/i.test(squash(el.getAttribute("aria-label") || labelled(el))))) compose.push("compose-dialog");
  const scope = commitScope ? commitScope.element : document;
  const inScope = (el) => scope === document || inCommitScope(el);
  const recipients = [];
  if (compose.length || checkout.length || (target && target.inForm)) {
    for (const el of all("[email]")) if (inScope(el)) recipients.push(squash(el.getAttribute("email")));
    for (const el of recipientFields) if (inScope(el) && !isOwnEdit(el)) { const value = squash(typeof el.value === "string" ? el.value : (el.querySelector("[email]") ? "" : el.textContent)); if (value) recipients.push(value); }
  }
  let body = null;
  for (const el of messageFields.filter((field) => inScope(field) && !isOwnEdit(field))) { const value = el.tagName === "TEXTAREA" || el.tagName === "INPUT" ? el.value : el.innerText; if (typeof value === "string" && (body === null || value.length > body.length)) body = value; }
  let amount = null;
  const fieldAmounts = target ? target.scopeAmounts : [];
  if (checkout.length || fieldAmounts.length || /checkout|cart|payment|billing|order/i.test(location.pathname)) {
    amount = (commitScope ? totalIn(commitScope.element) : null) || (fieldAmounts.length ? fieldAmounts[0] : null) || (commitScope ? onlyAmountIn(commitScope.element) : null) || totalIn(document.body);
  }
  return { url: location.href, timeOrigin: performance.timeOrigin, moneyEvidence: moneyEvidence.length, checkout, compose, target, recipients: Array.from(new Set(recipients)).slice(0, 50), body, amount };
}`;

export const probeExpression = (spec: ProbeTargetSpec): string =>
  `(${PROBE_SOURCE})(${JSON.stringify(spec)})`;
