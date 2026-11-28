/**
 * A narrow Keystone (SLP MCP) client for this lane: a fixed allowlist of read tools for client
 * profiles, mail and SMS codes, the vault wiki and Flow, plus the one Drive upload start. The
 * caller's Keystone key comes from the environment (`KEYSTONE_URL`, `KEYSTONE_API_KEY`); results
 * are data for the server, and OTP codes inside them never reach a model.
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const KEYSTONE_TOOLS = [
  "client_profile",
  "clients_list",
  "gmail_search",
  "gmail_read",
  "quo_list_numbers",
  "quo_list_messages",
  "twilio_list_messages",
  "obsidian_search",
  "obsidian_read_note",
  "flow_get_project",
  "drive_upload_url",
  "drive_read",
] as const;
export type KeystoneToolName = (typeof KEYSTONE_TOOLS)[number];

export class KeystoneGatewayError extends Schema.TaggedError<KeystoneGatewayError>()(
  "KeystoneGatewayError",
  {
    code: Schema.Literals(["not-configured", "denied", "failed"]),
    message: Schema.String,
  },
) {}

export interface KeystoneGatewayOptions {
  readonly url?: string | undefined;
  readonly token?: string | undefined;
  readonly actAsEmail?: string | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
  readonly allowLoopback?: boolean | undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

const UnknownJson = Schema.fromJsonString(Schema.Unknown);
const parseJson = Schema.decodeUnknownSync(UnknownJson);
const parseJsonOption = Schema.decodeUnknownOption(UnknownJson);
const encodeJson = Schema.encodeSync(UnknownJson);
const isGatewayError = Schema.is(KeystoneGatewayError);

const payloadFor = (text: string, contentType: string, id: number): unknown => {
  if (!contentType.includes("text/event-stream")) return parseJson(text);
  for (const line of text.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const value = parseJson(line.slice(5).trim());
    if (isRecord(value) && value["id"] === id) return value;
  }
  throw new Error("Keystone ended its response before the tool result.");
};

export interface KeystoneGatewayService {
  readonly call: (
    name: KeystoneToolName,
    args: Readonly<Record<string, unknown>>,
  ) => Effect.Effect<unknown, KeystoneGatewayError>;
  readonly configured: boolean;
}

export class KeystoneGateway extends Context.Service<KeystoneGateway, KeystoneGatewayService>()(
  "t3/fork/secrets/keystone/KeystoneGateway",
) {}

const makeKeystoneGateway = (options: KeystoneGatewayOptions = {}): KeystoneGatewayService => {
  let url = options.url ?? process.env["KEYSTONE_URL"] ?? null;
  const token = options.token ?? process.env["KEYSTONE_API_KEY"] ?? null;
  const actAs = options.actAsEmail ?? process.env["KEYSTONE_ACT_AS_EMAIL"] ?? null;
  const request = options.fetch ?? globalThis.fetch;
  if (url !== null) {
    try {
      const endpoint = new URL(url);
      const loopback = ["127.0.0.1", "localhost", "::1"].includes(endpoint.hostname);
      if (endpoint.protocol !== "https:" && !(options.allowLoopback === true && loopback))
        url = null;
    } catch {
      url = null;
    }
  }
  const configured = url !== null && token !== null && token !== "";
  let sequence = 0;

  const call: KeystoneGatewayService["call"] = (name, args) =>
    Effect.tryPromise({
      try: async () => {
        if (!(KEYSTONE_TOOLS as ReadonlyArray<string>).includes(name)) {
          throw new KeystoneGatewayError({
            code: "denied",
            message: `${name} is not available here.`,
          });
        }
        if (!configured || url === null || token === null) {
          throw new KeystoneGatewayError({
            code: "not-configured",
            message: "Keystone is not connected on this machine.",
          });
        }
        sequence += 1;
        const id = sequence;
        const response = await request(url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
            ...(actAs === null ? {} : { "X-Act-As-Email": actAs }),
          },
          body: encodeJson({
            jsonrpc: "2.0",
            id,
            method: "tools/call",
            params: { name, arguments: args },
          }),
          signal: AbortSignal.timeout(20_000),
        });
        if (!response.ok) throw new Error(`Keystone returned HTTP ${response.status}.`);
        const text = await response.text();
        if (text.length > MAX_RESPONSE_BYTES)
          throw new Error("Keystone returned an oversized response.");
        const payload = payloadFor(text, response.headers.get("content-type") ?? "", id);
        if (!isRecord(payload)) throw new Error("Keystone returned an invalid response.");
        if (isRecord(payload["error"])) {
          throw new Error(
            String(payload["error"]["message"] ?? "Keystone rejected the call.").slice(0, 300),
          );
        }
        const result = payload["result"];
        if (isRecord(result) && result["isError"] === true) {
          throw new Error("The Keystone tool could not complete this action.");
        }
        if (isRecord(result) && "structuredContent" in result) return result["structuredContent"];
        if (isRecord(result) && Array.isArray(result["content"])) {
          const text = result["content"]
            .map((part) => (isRecord(part) && typeof part["text"] === "string" ? part["text"] : ""))
            .join("");
          return Option.getOrElse(parseJsonOption(text), () => text);
        }
        return result;
      },
      catch: (cause) =>
        isGatewayError(cause)
          ? cause
          : new KeystoneGatewayError({
              code: "failed",
              message:
                cause instanceof Error ? cause.message.slice(0, 300) : "Keystone call failed.",
            }),
    });

  return { call, configured };
};

export const layer = Layer.sync(KeystoneGateway, () => KeystoneGateway.of(makeKeystoneGateway()));
