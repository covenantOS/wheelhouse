/**
 * Form autopilot with provenance. The desktop scans the form and
 * types values (it also refuses password, code, card, SSN and birth-date fields on its own); this
 * service decides which fact fills which field. Facts come from the preferences, Keystone's
 * `client_profile`, the Flow project and the vault; everything reaching a model is value-free.
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { layer as prefsLayer, SitePrefs, type SitePrefsService } from "../prefs/SitePrefs.ts";
import {
  KeystoneGateway,
  layer as keystoneLayer,
  type KeystoneGatewayService,
} from "../secrets/keystone.ts";
import {
  layer as jobsLayer,
  SecretJobs,
  type SecretJobsService,
  SecretJobUnavailable,
} from "../secrets/SecretJobs.ts";
import { CANONICAL_KEYS, type CanonicalKey, type ScannedField } from "./fieldMap.ts";
import {
  factsFromJson,
  factsFromNote,
  factsFromPrefs,
  mergeFacts,
  type Fact,
  type FactMap,
  type FactSource,
} from "./facts.ts";
import { humanFormFor, planFill, type FillPlan } from "./plan.ts";

export interface FormFillInput {
  readonly tabId: string;
  readonly client?: string | undefined;
  readonly selector?: string | undefined;
  readonly values?: Readonly<Record<string, string>> | undefined;
  readonly overwrite?: boolean | undefined;
  readonly sources?: ReadonlyArray<FactSource> | undefined;
}

export interface FormFillOutput {
  readonly origin: string;
  readonly applied: number;
  readonly filled: FillPlan["filled"];
  readonly skipped: FillPlan["skipped"];
  readonly needs: FillPlan["needs"];
  readonly humanForm: Record<string, unknown> | null;
  readonly sourcesUsed: ReadonlyArray<FactSource>;
  readonly hint: string | null;
  readonly submitted: false;
}

export interface FormAutopilotService {
  readonly fillForm: (input: FormFillInput) => Effect.Effect<FormFillOutput, SecretJobUnavailable>;
}

export class FormAutopilot extends Context.Service<FormAutopilot, FormAutopilotService>()(
  "t3/fork/forms/FormAutopilot",
) {}

const SCAN_TIMEOUT_MS = 20_000;
const FILL_TIMEOUT_MS = 20_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const asText = (value: unknown): string | null => (typeof value === "string" ? value : null);

const parseScan = (
  data: unknown,
): { origin: string; fields: ReadonlyArray<ScannedField> } | null => {
  if (!isRecord(data) || typeof data["origin"] !== "string" || !Array.isArray(data["fields"])) {
    return null;
  }
  const fields = data["fields"].filter(isRecord).map((raw): ScannedField => ({
    marker: String(raw["marker"] ?? ""),
    tag: String(raw["tag"] ?? "input"),
    type: String(raw["type"] ?? "text"),
    name: String(raw["name"] ?? ""),
    id: String(raw["id"] ?? ""),
    label: String(raw["label"] ?? ""),
    placeholder: String(raw["placeholder"] ?? ""),
    autocomplete: String(raw["autocomplete"] ?? ""),
    required: raw["required"] === true,
    filled: raw["filled"] === true,
    maxLength: typeof raw["maxLength"] === "number" ? raw["maxLength"] : null,
    options: Array.isArray(raw["options"]) ? raw["options"].map(String) : [],
  }));
  return { origin: data["origin"], fields: fields.filter((field) => field.marker !== "") };
};

const knownKeys: ReadonlySet<string> = new Set(CANONICAL_KEYS);

const humanFacts = (values: Readonly<Record<string, string>> | undefined): FactMap => {
  const map: FactMap = {};
  for (const [key, value] of Object.entries(values ?? {})) {
    if (!knownKeys.has(key) || value.trim() === "" || value.length > 500) continue;
    map[key as CanonicalKey] = {
      key: key as CanonicalKey,
      value: value.trim(),
      source: "human",
      detail: "from your request",
      updatedAt: null,
      confidence: 0.99,
    } satisfies Fact;
  }
  return map;
};

export const makeFormAutopilot = (
  jobs: SecretJobsService,
  keystone: KeystoneGatewayService,
  prefs: SitePrefsService,
): FormAutopilotService => {
  const keystoneFacts = (client: string) =>
    keystone.call("client_profile", { client }).pipe(
      Effect.map((profile) =>
        factsFromJson(
          profile,
          "keystone",
          "client_profile",
          isRecord(profile) ? asText(profile["updatedAt"] ?? profile["updated_at"]) : null,
        ),
      ),
      Effect.orElseSucceed((): FactMap => ({})),
    );

  const flowFacts = (client: string) =>
    keystone.call("flow_get_project", { id: client }).pipe(
      Effect.map((project) => factsFromJson(project, "flow", "flow_project")),
      Effect.orElseSucceed((): FactMap => ({})),
    );

  const vaultFacts = Effect.fn("FormAutopilot.vaultFacts")(
    function* (client: string) {
      const found = yield* keystone.call("obsidian_search", { query: `${client} contact`, max: 5 });
      const hits = Array.isArray(found)
        ? found
        : isRecord(found) && Array.isArray(found["results"])
          ? found["results"]
          : [];
      const hit = hits
        .filter(isRecord)
        .map((entry) => asText(entry["path"]) ?? asText(entry["note"]) ?? asText(entry["file"]))
        .find((path): path is string => path !== null && /people|contacts|clients/i.test(path));
      if (hit === undefined) return {} as FactMap;
      const note = yield* keystone.call("obsidian_read_note", { path: hit });
      const text =
        typeof note === "string" ? note : isRecord(note) ? (asText(note["content"]) ?? "") : "";
      return factsFromNote(text, hit.split("/").pop()?.replace(/\.md$/i, "") ?? hit, null);
    },
    Effect.orElseSucceed((): FactMap => ({})),
  );

  const fillForm: FormAutopilotService["fillForm"] = Effect.fn("FormAutopilot.fillForm")(
    function* (input) {
      const scan = yield* jobs.submit(
        { _tag: "formRead", tabId: input.tabId, selector: input.selector ?? null },
        SCAN_TIMEOUT_MS,
      );
      const form = scan.ok ? parseScan(scan.data) : null;
      if (form === null) {
        return {
          origin: "",
          applied: 0,
          filled: [],
          skipped: [],
          needs: [],
          humanForm: null,
          sourcesUsed: [],
          hint: "No fillable form found on the page.",
          submitted: false,
        } satisfies FormFillOutput;
      }
      const wanted: ReadonlyArray<FactSource> = input.sources ?? [
        "prefs",
        "keystone",
        "flow",
        "vault",
      ];
      const maps: Partial<Record<FactSource, FactMap>> = { human: humanFacts(input.values) };
      if (wanted.includes("prefs")) {
        maps.prefs = factsFromPrefs(yield* prefs.read(form.origin));
      }
      if (input.client !== undefined && keystone.configured) {
        const client = input.client;
        if (wanted.includes("keystone")) maps.keystone = yield* keystoneFacts(client);
        if (wanted.includes("flow")) maps.flow = yield* flowFacts(client);
        if (wanted.includes("vault")) maps.vault = yield* vaultFacts(client);
      }
      const plan = planFill(form.fields, mergeFacts(maps), { overwrite: input.overwrite === true });
      let applied = 0;
      if (plan.fields.length > 0) {
        const result = yield* jobs.submit(
          {
            _tag: "formFill",
            tabId: input.tabId,
            origin: form.origin,
            fields: plan.fields,
            chips: plan.chips,
          },
          FILL_TIMEOUT_MS,
        );
        applied =
          result.ok && isRecord(result.data) && typeof result.data["applied"] === "number"
            ? result.data["applied"]
            : 0;
      }
      const credentialFields = plan.skipped.filter((entry) => entry.reason === "password");
      return {
        origin: form.origin,
        applied,
        filled: plan.filled,
        skipped: plan.skipped,
        needs: plan.needs,
        humanForm: humanFormFor(plan.needs),
        sourcesUsed: [...new Set(plan.filled.map((entry) => entry.source))],
        hint:
          credentialFields.length > 0
            ? "Password fields are never filled here; use fill_credential with a saved login reference."
            : null,
        submitted: false,
      } satisfies FormFillOutput;
    },
  );

  return { fillForm };
};

export const layer = Layer.effect(
  FormAutopilot,
  Effect.gen(function* () {
    return FormAutopilot.of(
      makeFormAutopilot(yield* SecretJobs, yield* KeystoneGateway, yield* SitePrefs),
    );
  }),
).pipe(Layer.provide(Layer.mergeAll(jobsLayer, keystoneLayer, prefsLayer)));

/** Audit args for a form run: the tab, the client slug and the names of the supplied keys, never values. */
export const formFillAuditArgs = (input: FormFillInput) => ({
  tabId: input.tabId,
  client: input.client ?? null,
  valueKeys: Object.keys(input.values ?? {}),
});
