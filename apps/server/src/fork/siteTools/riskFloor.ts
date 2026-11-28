/**
 * Risk floors for site tools: the method sets a minimum, path words and GraphQL operations raise
 * it, and no label or override goes below it. A GET is read only when Will marked it read in the
 * site tools review; traffic never proves a GET is a read, so every other GET is at least submit.
 */
import { riskRank, type HttpMethod, type RiskClass, type SiteEndpoint } from "@t3tools/contracts";

const MONEY =
  /pay|checkout|invoice|charge|billing|purchase|order|subscription|price|card|payout|refund|tip/i;
const PEOPLE =
  /message|sms|email|mail|reply|comment|post|invite|share|review|tweet|dm|chat|conversation|announce|notify/i;
const DESTRUCTIVE =
  /delete|remove|destroy|cancel|close|archive|deactivat|revoke|reset|purge|dissociat/i;
const ACCOUNT =
  /login|logout|password|token|auth|permission|role|user|member|account|profile|setting|config|tenant|workspace/i;
const PUBLISH = /publish|deploy|release|launch|go[-_]?live|promote|broadcast/i;

const ACTION_WORDS = new Set([
  "logout",
  "signout",
  "unsubscribe",
  "subscribe",
  "confirm",
  "approve",
  "accept",
  "decline",
  "reject",
  "toggle",
  "mark",
  "trigger",
  "execute",
  "run",
  "activate",
  "deactivate",
  "enable",
  "disable",
  "delete",
  "remove",
  "destroy",
  "cancel",
  "archive",
  "revoke",
  "reset",
  "purge",
  "send",
  "publish",
  "deploy",
  "pay",
  "charge",
  "refund",
  "checkout",
  "purchase",
  "buy",
  "invite",
  "share",
  "vote",
  "like",
  "follow",
  "unfollow",
  "create",
  "update",
  "set",
  "add",
  "import",
  "sync",
  "save",
  "submit",
  "upload",
  "move",
  "assign",
  "transfer",
]);

export const maxRisk = (left: RiskClass, right: RiskClass): RiskClass =>
  riskRank(left) >= riskRank(right) ? left : right;

const wordsOf = (text: string): ReadonlyArray<string> =>
  text
    .replace(/\{[^}]*\}/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);

const hasActionWord = (text: string): boolean =>
  wordsOf(text).some((word) => ACTION_WORDS.has(word));

/** The class a write names by its words; plain writes are `submit`. */
const escalate = (text: string): RiskClass => {
  if (MONEY.test(text)) return "money";
  if (PEOPLE.test(text)) return "people";
  if (PUBLISH.test(text)) return "publish";
  if (ACCOUNT.test(text)) return "account";
  if (DESTRUCTIVE.test(text)) return "destructive";
  return "submit";
};

/**
 * Method floor, then path-word escalation. A GET whose path names an action is a write; any
 * other GET is `submit` until Will marks it read.
 */
export const riskFor = (
  method: HttpMethod,
  template: string,
  _hasBody: boolean,
  markedRead = false,
): RiskClass => {
  if (method === "DELETE") return "destructive";
  if (method === "GET") {
    if (hasActionWord(template)) return escalate(template);
    return markedRead ? "read" : "submit";
  }
  return escalate(template);
};

const stripGraphql = (text: string): string =>
  text
    .replace(/"""[\s\S]*?"""/g, " ")
    .replace(/"(?:\\.|[^"\\\n])*"/g, " ")
    .replace(/#[^\n\r]*/g, " ");

/** The most dangerous operation type a GraphQL document defines, or null when it is not one. */
export const graphqlOperationOf = (text: string): "query" | "mutation" | "subscription" | null => {
  const tokens = stripGraphql(text).match(/[A-Za-z_][A-Za-z0-9_]*|[{}()]/g) ?? [];
  const kinds = new Set<string>();
  let braces = 0;
  let parens = 0;
  for (const token of tokens) {
    if (token === "(") parens += 1;
    else if (token === ")") parens = Math.max(0, parens - 1);
    else if (token === "{") {
      if (braces === 0 && parens === 0) kinds.add("query");
      braces += 1;
    } else if (token === "}") braces = Math.max(0, braces - 1);
    else if (
      braces === 0 &&
      parens === 0 &&
      (token === "query" || token === "mutation" || token === "subscription")
    )
      kinds.add(token);
  }
  if (kinds.has("mutation")) return "mutation";
  if (kinds.has("subscription")) return "subscription";
  return kinds.has("query") ? "query" : null;
};

const propertyNames = (schema: SiteEndpoint["querySchema"]): ReadonlySet<string> => {
  const properties = (schema as { properties?: Record<string, unknown> } | null)?.properties;
  return new Set(properties === undefined ? [] : Object.keys(properties));
};

const isGraphqlEndpoint = (endpoint: SiteEndpoint): boolean => {
  if (/graphql|(^|\/)gql(\/|$)/i.test(endpoint.pathTemplate)) return true;
  for (const schema of [endpoint.querySchema, endpoint.bodySchema]) {
    const names = propertyNames(schema);
    if (names.has("operationName")) return true;
    if (names.has("query") && (names.has("variables") || names.has("extensions"))) return true;
  }
  return false;
};

/** What the endpoint can never be labeled below, whatever was learned or overridden. */
export const endpointRiskFloor = (
  endpoint: Pick<SiteEndpoint, "method" | "pathTemplate" | "bodySchema" | "responseSchema">,
  markedRead = false,
): RiskClass => {
  const floor = riskFor(
    endpoint.method,
    endpoint.pathTemplate,
    endpoint.bodySchema !== null,
    markedRead,
  );
  return endpoint.method === "GET" && endpoint.responseSchema === null
    ? maxRisk(floor, "submit")
    : floor;
};

/**
 * An override raises freely; it cannot lower the class below the endpoint's floor. Will asking
 * for `read` on a GET is itself his read mark, which lifts the GET floor but never the floor an
 * action word in the path sets.
 */
export const overriddenRisk = (
  endpoint: SiteEndpoint,
  requested: RiskClass,
  markedRead = false,
): RiskClass =>
  maxRisk(
    requested,
    endpointRiskFloor(endpoint, markedRead || (requested === "read" && endpoint.method === "GET")),
  );

/** The class one call runs at: stored label, endpoint floor and the GraphQL operation it sends. */
export const siteCallRisk = (
  endpoint: SiteEndpoint,
  args: Record<string, unknown>,
  markedRead = false,
): RiskClass => {
  let risk = maxRisk(endpoint.risk, endpointRiskFloor(endpoint, markedRead));
  if (!isGraphqlEndpoint(endpoint)) return risk;
  const document = typeof args["query"] === "string" ? args["query"] : null;
  const operation = document === null ? null : graphqlOperationOf(document);
  if (operation === "query") return risk;
  const words = document === null ? "" : stripGraphql(document);
  risk = maxRisk(risk, escalate(`${endpoint.pathTemplate} ${words}`));
  return risk;
};
