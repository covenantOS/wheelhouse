// @effect-diagnostics globalTimers:off - the build yields to the event loop between locales.
import { normalizeNumerals } from "./pageCommit.ts";

const LETTERS = "abcdefghijklmnopqrstuvwxyz";

const twoLetterCodes = (alphabet: string) =>
  [...alphabet].flatMap((first) => [...alphabet].map((second) => first + second));

const WHITESPACE_RUN = /\s+/g;

/**
 * Marks other ICU and CLDR versions render that this server's ICU may not, so a page formatted by
 * another runtime still shows evidence. Grows when a review finds a version difference.
 */
const CROSS_ICU_ALIASES: ReadonlyArray<readonly [string, string]> = [
  ["грн", "UAH"],
  ["грн.", "UAH"],
  ["₴", "UAH"],
  ["руб.", "RUB"],
  ["руб", "RUB"],
  ["₽", "RUB"],
  ["лв.", "BGN"],
  ["лв", "BGN"],
  ["ден.", "MKD"],
  ["ден", "MKD"],
  ["дин.", "RSD"],
  ["дин", "RSD"],
  ["сом", "KGS"],
  ["сўм", "UZS"],
  ["so'm", "UZS"],
  ["тг", "KZT"],
  ["₸", "KZT"],
  ["Ft", "HUF"],
  ["lei", "RON"],
  ["zł", "PLN"],
  ["Kč", "CZK"],
];

/**
 * Every currency mark ICU renders, as [token, ISO code or null when several currencies share it].
 * Formats each ISO 4217 currency with currencyDisplay symbol and narrowSymbol in every supported
 * base language, its likely region, and each region's likely language.
 */
const buildCurrencyTokens = async (): Promise<ReadonlyArray<readonly [string, string | null]>> => {
  const languages = Intl.NumberFormat.supportedLocalesOf(twoLetterCodes(LETTERS), {
    localeMatcher: "lookup",
  });
  const regionNames = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
  const regions = twoLetterCodes(LETTERS.toUpperCase()).filter((region) => {
    try {
      return regionNames.of(region) !== undefined;
    } catch {
      return false;
    }
  });
  const locales = new Set<string>(languages);
  for (const language of languages) {
    const region = new Intl.Locale(language).maximize().region;
    if (region !== undefined) locales.add(`${language}-${region}`);
  }
  for (const region of regions) {
    const language = new Intl.Locale(`und-${region}`).maximize().language;
    if (language !== "und") locales.add(`${language}-${region}`);
  }
  const owners = new Map<string, Set<string>>();
  const record = (token: string, currency: string) => {
    if (token.length === 0 || /\d/.test(token)) return;
    owners.set(token, (owners.get(token) ?? new Set()).add(currency));
  };
  for (const locale of locales) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    for (const currency of Intl.supportedValuesOf("currency"))
      for (const currencyDisplay of ["symbol", "narrowSymbol"] as const)
        for (const part of new Intl.NumberFormat(locale, {
          style: "currency",
          currency,
          currencyDisplay,
        }).formatToParts(1)) {
          if (part.type !== "currency") continue;
          const token = normalizeNumerals(part.value).replaceAll(WHITESPACE_RUN, " ").trim();
          record(token, currency);
          record(token.replace(/\.+$/, ""), currency);
        }
  }
  for (const [token, currency] of CROSS_ICU_ALIASES) record(normalizeNumerals(token), currency);
  return [...owners].map(([token, currencies]) =>
    currencies.size === 1 ? ([token, [...currencies][0]!] as const) : ([token, null] as const),
  );
};

let script: Promise<string> | null = null;

/**
 * Sets the token list in one document's guard world, where the probe indexes it once. Built once
 * per server on first use, yielding to the event loop between locales.
 */
export const currencyTokenScript = (): Promise<string> => {
  script ??= buildCurrencyTokens().then(
    (tokens) => `globalThis.__wheelhouseCurrencyTokens = Object.freeze(${JSON.stringify(tokens)});`,
  );
  return script;
};
