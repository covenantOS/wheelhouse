/**
 * A credential's first use on a site needs Will's own answer: the request bypasses `decide`, so
 * no grant, Allow everything or YOLO covers it, and a release by a mode is asked again. Approvals
 * are kept per site and per credential hash in `secrets.sqlite`.
 */
import {
  ActionStepId,
  type ActionDecision,
  type AgentAction,
  BrowserSecretRef,
  parseSecretRef,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { ApprovalLedger } from "../actions/ApprovalLedger.ts";
import { areaDatabasePath, openAreaSql, type AreaMigration } from "../areaDatabase.ts";
import { iso, randomId } from "./support.ts";

const MIGRATIONS: ReadonlyArray<AreaMigration> = [
  {
    version: 1,
    sql: `
      CREATE TABLE credential_first_use (
        origin TEXT NOT NULL,
        credential_key TEXT NOT NULL,
        approved_at TEXT NOT NULL,
        PRIMARY KEY (origin, credential_key)
      );
    `,
  },
];

const FIRST_USE_TIMEOUT_MS = 300_000;
const MAX_ASKS = 4;

type DigestService = Digest.Digest["Service"];

export type FirstUseLedger = Pick<ApprovalLedger["Service"], "requestApproval">;

export interface FirstUseService {
  readonly require: (
    ledger: FirstUseLedger,
    fill: AgentAction,
    secretRef: string,
  ) => Effect.Effect<boolean>;
}

export class FirstUse extends Context.Service<FirstUse, FirstUseService>()(
  "t3/fork/secrets/FirstUse",
) {}

const decodeSecretRef = Schema.decodeUnknownOption(BrowserSecretRef);

const credentialKey = (digest: DigestService, origin: string, username: string) =>
  digest.digestHex(Digest.sha256, new TextEncoder().encode(`${origin}\n${username}`));

/** `w***@acme.test` for an email, `w***` otherwise: enough for Will to recognise the login. */
export const maskedLogin = (username: string): string => {
  const at = username.lastIndexOf("@");
  const head = username.slice(0, 1);
  return at > 0 ? `${head}***${username.slice(at)}` : `${head}***`;
};

const humanApproved = (decision: ActionDecision) =>
  decision.verdict === "allow" && decision.reason === "answered-by-human";

export const makeFirstUse = (
  store: {
    readonly approved: (origin: string, key: string) => Effect.Effect<boolean>;
    readonly remember: (origin: string, key: string, at: string) => Effect.Effect<void>;
  },
  digest: DigestService,
  timeoutMs = FIRST_USE_TIMEOUT_MS,
): FirstUseService => ({
  require: Effect.fn("secrets.firstUse.require")(function* (
    ledger: FirstUseLedger,
    fill: AgentAction,
    secretRef: string,
  ) {
    const ref = decodeSecretRef(secretRef);
    if (Option.isNone(ref)) return false;
    const parsed = parseSecretRef(ref.value);
    if (parsed.kind !== "cred") return false;
    const key = yield* credentialKey(digest, parsed.origin, parsed.username);
    if (yield* store.approved(parsed.origin, key)) return true;
    const deadline = (yield* Clock.currentTimeMillis) + timeoutMs;
    for (let asked = 0; asked < MAX_ASKS; asked += 1) {
      const left = deadline - (yield* Clock.currentTimeMillis);
      if (left <= 0) return false;
      const action: AgentAction = {
        ...fill,
        stepId: ActionStepId.make(`step_${randomId()}`),
        operation: "credential_first_use",
        risk: "account",
        reversibility: "irreversible",
        argsRedacted: { site: parsed.origin, login: maskedLogin(parsed.username) },
        preview: null,
      };
      const decision = yield* ledger.requestApproval(action, null, Duration.millis(left)).pipe(
        Effect.flatMap((wait) => wait.decision),
        Effect.orElseSucceed((): ActionDecision => ({
          verdict: "refuse",
          reason: "stopped",
          grantId: null,
        })),
      );
      if (humanApproved(decision)) {
        yield* store.remember(parsed.origin, key, iso(yield* Clock.currentTimeMillis));
        return true;
      }
      if (decision.verdict !== "allow") return false;
    }
    return false;
  }),
});

const openFirstUseStore = Effect.fn("secrets.openFirstUseStore")(function* (filename: string) {
  const sql = yield* openAreaSql(filename, MIGRATIONS, "secrets");
  return {
    approved: (origin: string, key: string) =>
      sql<{ n: number }>`
        SELECT COUNT(*) AS n FROM credential_first_use WHERE origin = ${origin} AND credential_key = ${key}
      `.pipe(
        Effect.map((rows) => (rows[0]?.n ?? 0) > 0),
        Effect.orElseSucceed(() => false),
      ),
    remember: (origin: string, key: string, at: string) =>
      sql`
        INSERT INTO credential_first_use (origin, credential_key, approved_at)
        VALUES (${origin}, ${key}, ${at})
        ON CONFLICT(origin, credential_key) DO NOTHING
      `.pipe(Effect.ignore),
  };
});

export const layer = Layer.effect(
  FirstUse,
  Effect.gen(function* () {
    const store = yield* openFirstUseStore(yield* areaDatabasePath("secrets"));
    return FirstUse.of(makeFirstUse(store, yield* Digest.Digest));
  }),
).pipe(Layer.provide(Digest.layerWebCrypto));
