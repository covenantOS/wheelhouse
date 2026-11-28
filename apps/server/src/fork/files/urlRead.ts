/**
 * Fetches a public https document for `read`. Refuses non-https, private and loopback addresses
 * (checked after DNS), more than three redirects, and bodies over the read limit.
 */
import * as NodeDnsPromises from "node:dns/promises";
import * as NodeNet from "node:net";

import * as Schema from "effect/Schema";

import { baseName } from "./names.ts";
import { MAX_READ_BYTES } from "./documents.ts";

const privateV4 = (address: string): boolean => {
  const [a = 0, b = 0] = address.split(".").map(Number);
  return (
    a === 10 ||
    a === 127 ||
    a === 0 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
};

export const isPrivateAddress = (address: string): boolean => {
  const kind = NodeNet.isIP(address);
  if (kind === 4) return privateV4(address);
  if (kind === 6) {
    const lower = address.toLowerCase();
    if (
      lower === "::1" ||
      lower === "::" ||
      lower.startsWith("fe80") ||
      lower.startsWith("fc") ||
      lower.startsWith("fd")
    )
      return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower)?.[1];
    return mapped !== undefined && privateV4(mapped);
  }
  return true;
};

export class UnsafeUrl extends Schema.TaggedError<UnsafeUrl>()("UnsafeUrl", {
  message: Schema.String,
}) {}

export const isUnsafeUrl = Schema.is(UnsafeUrl);

export interface FetchedDocument {
  readonly name: string;
  readonly data: Buffer;
}

export const fetchPublicDocument = async (
  input: string,
  options: {
    readonly fetcher?: typeof fetch;
    readonly resolveHost?: (host: string) => Promise<ReadonlyArray<string>>;
  } = {},
): Promise<FetchedDocument> => {
  const fetcher = options.fetcher ?? fetch;
  const resolveHost =
    options.resolveHost ??
    (async (host: string) =>
      (await NodeDnsPromises.lookup(host, { all: true })).map((entry) => entry.address));
  let url = new URL(input);
  for (let hop = 0; hop < 4; hop += 1) {
    if (url.protocol !== "https:")
      throw new UnsafeUrl({ message: "Only https links can be read." });
    const hostname = url.hostname.replace(/^\[|\]$/g, "");
    const addresses = NodeNet.isIP(hostname) === 0 ? await resolveHost(hostname) : [hostname];
    if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
      throw new UnsafeUrl({ message: "That address is not a public site." });
    }
    const response = await fetcher(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (location === null) throw new UnsafeUrl({ message: "Redirect without a target." });
      url = new URL(location, url);
      continue;
    }
    if (!response.ok) throw new UnsafeUrl({ message: `The site answered ${response.status}.` });
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_READ_BYTES)
      throw new UnsafeUrl({ message: "That file is over 50 MB." });
    const data = Buffer.from(await response.arrayBuffer());
    if (data.length > MAX_READ_BYTES) throw new UnsafeUrl({ message: "That file is over 50 MB." });
    const disposition = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(
      response.headers.get("content-disposition") ?? "",
    )?.[1];
    const type = response.headers.get("content-type") ?? "";
    const guessed =
      disposition ??
      (baseName(url.pathname) || "page") +
        (baseName(url.pathname).includes(".")
          ? ""
          : type.includes("pdf")
            ? ".pdf"
            : type.includes("csv")
              ? ".csv"
              : type.includes("html")
                ? ".html"
                : type.includes("json")
                  ? ".json"
                  : ".txt");
    return { name: decodeURIComponent(guessed), data };
  }
  throw new UnsafeUrl({ message: "Too many redirects." });
};
