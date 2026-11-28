/**
 * Risk classes for the native tools. Reads stay `read`. Touching another app's UI is `input`
 * (pattern actions write into another process even though they never steal focus), and a press
 * or click on a control whose name says it commits, sends, deletes or pays rises to that class so
 * the ledger asks the way it would for the same click in a tab. Names only raise a class.
 */
import type { ActionTarget, NativeActionKind, RiskClass } from "@t3tools/contracts";
import { NativeWindowRef } from "@t3tools/contracts";

const MONEY = /\b(pay|payment|charge|purchase|buy|refund|transfer|wire|checkout)\b/i;
const PEOPLE = /\b(send|email|e-?mail|text|message|invite|share|reply|forward)\b/i;
const DESTRUCTIVE = /\b(delete|remove|erase|void|discard|clear all|overwrite|uninstall)\b/i;
const ACCOUNT = /\b(sign out|log ?out|password|permissions?|authorize|revoke)\b/i;
const PUBLISH = /\b(publish|post|upload|deploy)\b/i;
const SUBMIT =
  /\b(save|submit|apply|confirm|finish|approve|record|create|ok|yes|done|print|export)\b/i;

const COMMITS: ReadonlySet<NativeActionKind> = new Set<NativeActionKind>(["press", "click"]);

export const nativeToolRisk = (tool: string): RiskClass => {
  switch (tool) {
    case "native_windows":
    case "native_snapshot":
    case "native_screenshot":
    case "native_release":
    case "vision_marks":
      return "read";
    default:
      return "input";
  }
};

export interface NativeActContext {
  readonly app: string;
  readonly title: string;
  readonly locale?: string;
  readonly textByRef?: Readonly<Record<string, string>>;
  readonly ref: string;
  readonly nodes: ReadonlyArray<{
    readonly ref: string;
    readonly parentRef: string | null;
    readonly role: string;
    readonly name: string;
    readonly value?: string | null;
  }>;
}

const ACTIVATION_MONEY = /\b(place|complete|confirm)( your)? (order|purchase|payment)\b/i;
const NON_COMMIT_NAME =
  /^\s*(cancel|cancel payment|cancel order|close|back|return|previous|next|home|dashboard|customers?|vendors?|accounts?|items?|products?|reports?|lists?|menu|navigation)\s*$/i;
const NON_COMMIT_ROLES = new Set(["list", "listitem", "tree", "treeitem", "tab", "menu"]);
const PAYMENT_SURFACE =
  /\b(secure checkout|checkout|payment|payments|cashier|order review|billing|purchase|shopping cart|bank transfer|wire transfer|write checks|pay bills|receive payments|transfer funds)\b/i;
const PAYMENT_DETAIL =
  /\b(order total|total due|amount due|card number|credit card|debit card|cvv|cvc|expiry|expiration date|billing address|invoice|subtotal|payment method|\$\s?\d)\b/i;
const PAYMENT_PROVIDER = /\b(stripe|paypal|square|venmo|shopify|quickbooks)\b/i;

export interface NativeTransactionTerms {
  readonly hash: string;
  readonly amounts: ReadonlyArray<string>;
  readonly payee: string | null;
  readonly orderId: string | null;
  readonly locale: string;
  readonly raw: string;
}

const CURRENCY = "US\\$|USD|CAD|AUD|NZD|HKD|SGD|EUR|GBP|JPY|CNY|INR|\\$|€|£|¥";
const AMOUNT = new RegExp(
  `^\\s*(order total|total due|amount due|payment amount|total|amount)\\s*:?\\s*(${CURRENCY})?\\s*([0-9][0-9.,'’\\s]*?)(?:\\s*(${CURRENCY}))?\\s*$`,
  "i",
);
const PAYEE = /^\s*(?:payee|pay to|merchant|vendor|recipient|seller)\s*:?\s+(.+)\s*$/i;
const ORDER =
  /^\s*(?:order|invoice|reference)\s+(?!total\b|date\b|status\b|subtotal\b)(?:id|number|no\.?|#)?\s*[:#]?\s*([A-Z0-9][A-Z0-9._-]{0,127})\s*$/i;

const normalizedTerm = (value: string): string =>
  value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US").slice(0, 256);

const localeInfo = (locale: string): { group: string; decimal: string } => {
  try {
    const parts = new Intl.NumberFormat(locale).formatToParts(12_345.6);
    return {
      group: parts.find((part) => part.type === "group")?.value ?? ",",
      decimal: parts.find((part) => part.type === "decimal")?.value ?? ".",
    };
  } catch {
    return { group: ",", decimal: "." };
  }
};

const localizedNumber = (input: string, locale: string): string => {
  const raw = input
    .normalize("NFKC")
    .trim()
    .replace(/[\s'’]/g, "");
  const { group, decimal } = localeInfo(locale);
  const normalizedGroup = group.normalize("NFKC").replace(/[\s'’]/g, "");
  const pieces = raw.split(decimal);
  if (pieces.length > 2) return `raw:${raw}`;
  const whole = pieces[0] ?? "";
  const fraction = pieces[1] ?? "";
  const grouped = normalizedGroup === "" ? [whole] : whole.split(normalizedGroup);
  if (
    !/^\d+$/.test(grouped[0] ?? "") ||
    (grouped.length > 1 &&
      ((grouped[0]?.length ?? 0) > 3 || grouped.slice(1).some((part) => !/^\d{3}$/.test(part)))) ||
    !/^\d*$/.test(fraction)
  )
    return `raw:${raw}`;
  const integer = grouped.join("").replace(/^0+(?=\d)/, "");
  const decimalDigits = fraction.replace(/0+$/, "");
  return decimalDigits === "" ? integer : `${integer}.${decimalDigits}`;
};

const normalizedCurrency = (mark: string | undefined): string => {
  if (mark === undefined) return "ambiguous(no currency)";
  const explicit: Readonly<Record<string, string>> = {
    US$: "USD",
    "€": "EUR",
    "£": "GBP",
    "¥": "ambiguous JPY/CNY",
  };
  const upper = mark.toUpperCase();
  return explicit[mark] ?? explicit[upper] ?? (upper === "$" ? "ambiguous($)" : upper);
};

const dialogTextHash = (text: string): string => {
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < text.length; index++) {
    hash ^= BigInt(text.charCodeAt(index));
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return `fnv1a64:${hash.toString(16).padStart(16, "0")}`;
};

const regionFor = (
  context: NativeActContext,
): {
  nodes: NativeActContext["nodes"];
  text: string;
} => {
  const byRef = new Map(context.nodes.map((node) => [node.ref, node]));
  let topRef = byRef.get(context.ref)?.parentRef ?? null;
  let regionRef: string | null = null;
  let current = topRef;
  const seen = new Set<string>();
  while (current !== null && !seen.has(current)) {
    seen.add(current);
    const node = byRef.get(current);
    if (node === undefined) break;
    topRef = node.ref;
    if (node.role.toLowerCase().includes("dialog")) {
      regionRef = node.ref;
      break;
    }
    current = node.parentRef;
  }
  regionRef ??= topRef;
  const nodes = context.nodes.filter((node) => {
    let ancestor: string | null = node.ref;
    const visited = new Set<string>();
    while (ancestor !== null && !visited.has(ancestor)) {
      if (ancestor === regionRef) return true;
      visited.add(ancestor);
      ancestor = byRef.get(ancestor)?.parentRef ?? null;
    }
    return false;
  });
  return { nodes, text: regionRef === null ? "" : (context.textByRef?.[regionRef] ?? "") };
};

export const nativeTransactionTerms = (
  context: NativeActContext | undefined,
): NativeTransactionTerms | null => {
  if (context === undefined) return null;
  const region = regionFor(context);
  const amounts: string[] = [];
  let payee: string | null = null;
  let orderId: string | null = null;
  for (const [index, node] of region.nodes.entries()) {
    const next = region.nodes[index + 1];
    const following =
      next !== undefined && next.parentRef === node.parentRef ? [next.name, next.value ?? ""] : [];
    const values = [node.value ?? "", ...following].filter((value) => value.trim() !== "");
    const texts = [node.name, node.value ?? "", ...values.map((value) => `${node.name} ${value}`)];
    for (const text of texts) {
      const amount = AMOUNT.exec(text);
      if (amount !== null)
        amounts.push(
          `${normalizedTerm(amount[1]!)}=${normalizedCurrency(amount[2] ?? amount[4])} ${localizedNumber(amount[3]!, context.locale ?? "en-US")}`,
        );
      payee ??=
        PAYEE.exec(text)?.[1]?.normalize("NFKC").trim().replace(/\s+/g, " ").slice(0, 256) ?? null;
      orderId ??=
        ORDER.exec(text)?.[1]?.normalize("NFKC").trim().replace(/\s+/g, " ").slice(0, 128) ?? null;
    }
  }
  const raw = region.text;
  if (raw.trim() === "") return null;
  return {
    hash: dialogTextHash(raw),
    amounts,
    payee: payee === null ? null : normalizedTerm(payee),
    orderId,
    locale: context.locale ?? "en-US",
    raw,
  };
};

const hasNativeTransactionContext = (context: NativeActContext): boolean => {
  const byRef = new Map(context.nodes.map((node) => [node.ref, node]));
  const ancestors: string[] = [];
  let current = byRef.get(context.ref);
  const seen = new Set<string>();
  while (current !== undefined && !seen.has(current.ref)) {
    seen.add(current.ref);
    ancestors.push(`${current.role} ${current.name}`);
    current = current.parentRef === null ? undefined : byRef.get(current.parentRef);
  }
  const identity = `${context.app} ${context.title} ${ancestors.join(" ")}`;
  if (PAYMENT_SURFACE.test(identity)) return true;
  const surrounding = context.nodes.map((node) => `${node.role} ${node.name}`).join(" ");
  return (
    (PAYMENT_PROVIDER.test(identity) || PAYMENT_SURFACE.test(surrounding)) &&
    (PAYMENT_DETAIL.test(surrounding) || MONEY.test(surrounding))
  );
};

const isMoneyActivation = (controlName: string, context: NativeActContext | undefined): boolean => {
  if (MONEY.test(controlName) || ACTIVATION_MONEY.test(controlName)) return true;
  const node = context?.nodes.find((candidate) => candidate.ref === context.ref);
  if (NON_COMMIT_NAME.test(controlName) || NON_COMMIT_ROLES.has(node?.role.toLowerCase() ?? ""))
    return false;
  return context !== undefined && hasNativeTransactionContext(context);
};

export const nativeActRisk = (
  action: NativeActionKind,
  controlName: string | null,
  context?: NativeActContext,
): RiskClass => {
  if (!COMMITS.has(action)) return "input";
  if (controlName === null || controlName.trim() === "")
    return isMoneyActivation("", context) ? "money" : "input";
  if (isMoneyActivation(controlName, context)) return "money";
  if (PEOPLE.test(controlName)) return "people";
  if (DESTRUCTIVE.test(controlName)) return "destructive";
  if (ACCOUNT.test(controlName)) return "account";
  if (PUBLISH.test(controlName)) return "publish";
  if (SUBMIT.test(controlName)) return "submit";
  return "input";
};

export const nativeWindowTarget = (window: string, app: string): ActionTarget => ({
  _tag: "NativeWindow",
  window: NativeWindowRef.make(window),
  app,
});
