import type { OtpSiteSettings, OtpSmsRoute, OtpSource } from "@t3tools/contracts";
import { ClientSlug, OTP_SOURCES, OtpInboxAddress, OtpSender } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const SOURCE_LABEL: Record<OtpSource, string> = {
  totp: "Authenticator seed",
  email: "Email code",
  sms: "Text message",
  human: "Ask me",
};

export const SOURCE_NOTE: Record<OtpSource, string> = {
  totp: "From the seed saved with the login. Nothing leaves this computer.",
  email: "Reads the newest code email through Keystone.",
  sms: "Reads the newest text through Keystone, Quo or Twilio.",
  human: "Asks you on this computer, then your phone.",
};

export const hostOf = (origin: string): string => {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
};

/** `Authenticator, then email from acme.test, then ask me`. */
export const orderSummary = (settings: OtpSiteSettings): string => {
  if (settings.order.length === 0) return "No source selected";
  return settings.order
    .map((source) =>
      source === "email" && settings.emailSenderDomain !== null
        ? `email from ${settings.emailSenderDomain}`
        : source === "totp"
          ? "authenticator"
          : source === "sms"
            ? "text"
            : source === "human"
              ? "ask me"
              : source,
    )
    .join(", then ");
};

export const moveSource = (
  order: ReadonlyArray<OtpSource>,
  source: OtpSource,
  direction: -1 | 1,
): ReadonlyArray<OtpSource> => {
  const index = order.indexOf(source);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= order.length) return order;
  const next = [...order];
  next[index] = order[target] as OtpSource;
  next[target] = source;
  return next;
};

export const toggleSource = (
  order: ReadonlyArray<OtpSource>,
  source: OtpSource,
): ReadonlyArray<OtpSource> => {
  if (order.includes(source))
    return order.length === 1 ? order : order.filter((entry) => entry !== source);
  const rank = (entry: OtpSource) => OTP_SOURCES.indexOf(entry);
  return [...order, source].toSorted((a, b) => {
    const known = (entry: OtpSource) => order.indexOf(entry);
    if (known(a) >= 0 && known(b) >= 0) return known(a) - known(b);
    return rank(a) - rank(b);
  });
};

/** A bare host or a pasted URL becomes the origin the relay matches on, or null. */
export const normalizeSiteInput = (input: string): string | null => {
  const text = input.trim();
  if (text === "") return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
    return url.protocol === "https:" && url.hostname.includes(".") ? url.origin : null;
  } catch {
    return null;
  }
};

export const newSettings = (origin: string): OtpSiteSettings => ({
  origin: origin as OtpSiteSettings["origin"],
  enabled: true,
  order: ["totp", "email", "sms", "human"],
  emailSenderDomain: null,
  emailInbox: null,
  messagePattern: null,
  sms: null,
});

const decodeInbox = Schema.decodeUnknownOption(OtpInboxAddress);
const decodeSender = Schema.decodeUnknownOption(OtpSender);
const decodeClient = Schema.decodeUnknownOption(ClientSlug);

/** An empty field clears the inbox; a bad address is `invalid`, so the field can say so. */
export const parseInbox = (
  text: string,
):
  | { readonly ok: true; readonly value: OtpSiteSettings["emailInbox"] }
  | { readonly ok: false } => {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: null };
  const decoded = decodeInbox(trimmed);
  return Option.isSome(decoded) ? { ok: true, value: decoded.value } : { ok: false };
};

/** `+18135550100, 22395` becomes the sender list, or null when any entry is not a number or short code. */
const parseSenders = (text: string): ReadonlyArray<OtpSender> | null => {
  const entries = text
    .split(/[\s,;]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  if (entries.length === 0 || entries.length > 10) return null;
  const senders: OtpSender[] = [];
  for (const entry of entries) {
    const decoded = decodeSender(entry);
    if (Option.isNone(decoded)) return null;
    senders.push(decoded.value);
  }
  return senders;
};

export interface SmsDraft {
  readonly provider: "quo" | "twilio";
  readonly phoneNumberId: string;
  readonly clientSlug: string;
  readonly toNumber: string;
  readonly senders: string;
}

export const smsDraftOf = (route: OtpSmsRoute | null): SmsDraft =>
  route === null
    ? { provider: "quo", phoneNumberId: "", clientSlug: "", toNumber: "", senders: "" }
    : route.provider === "quo"
      ? {
          provider: "quo",
          phoneNumberId: route.phoneNumberId,
          clientSlug: "",
          toNumber: "",
          senders: route.participants.join(", "),
        }
      : {
          provider: "twilio",
          phoneNumberId: "",
          clientSlug: route.client,
          toNumber: route.toNumber,
          senders: route.senders.join(", "),
        };

/** The route a complete draft describes, or null while a field is empty or malformed. */
export const smsRouteOf = (draft: SmsDraft): OtpSmsRoute | null => {
  const senders = parseSenders(draft.senders);
  if (senders === null) return null;
  if (draft.provider === "quo") {
    const phoneNumberId = draft.phoneNumberId.trim();
    return phoneNumberId === "" ? null : { provider: "quo", phoneNumberId, participants: senders };
  }
  const client = decodeClient(draft.clientSlug.trim());
  const toNumber = decodeSender(draft.toNumber.trim());
  return Option.isSome(client) && Option.isSome(toNumber)
    ? { provider: "twilio", client: client.value, toNumber: toNumber.value, senders }
    : null;
};
