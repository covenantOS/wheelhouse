import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { AdoptT3, layer } from "./AdoptT3.ts";
import lewisFixture from "./fixtures/lewis-settings.shape.json" with { type: "json" };
import { buildPlan, type CurrentSettings } from "./plan.ts";

const SECRETS = [
  "SECRET-VALUE-OPENCODE",
  "SECRET-ENV-NAME",
  "SECRET-CONFIG-KEY",
  "SECRET-URL-PASS",
  "SECRET-MCP-TOKEN",
  "SECRET-LITERAL-SENSITIVE",
  "op://vault/item/field",
] as const;

const source = (): Record<string, unknown> => {
  const settings = structuredClone(lewisFixture) as unknown as {
    providerInstances: Record<string, unknown>;
  } & Record<string, unknown>;
  Object.assign(settings.providerInstances, {
    claudeAgent: {
      driver: "claudeAgent",
      enabled: true,
      environment: [
        { name: "ANTHROPIC_API_KEY", value: "SECRET-ENV-NAME", sensitive: false },
        { name: "CLAUDE_FLAVOR", value: "plain", sensitive: false },
      ],
      config: { binaryPath: "/scrubbed/claude", apiKey: "SECRET-CONFIG-KEY" },
    },
    kiro: {
      driver: "kiro",
      enabled: false,
      environment: [
        {
          name: "KIRO_ACCESS",
          value: "",
          sensitive: true,
          secret: { provider: "onepassword", reference: "op://vault/item/field" },
        },
      ],
    },
    muse: {
      driver: "muse",
      enabled: true,
      config: { apiEndpoint: "https://user:SECRET-URL-PASS@scrubbed.invalid" },
    },
    antigravity: {
      driver: "antigravity",
      enabled: true,
      config: {
        mcpServers: {
          github: {
            command: "npx",
            env: { GITHUB_TOKEN: "SECRET-MCP-TOKEN", MODE: "fast" },
          },
        },
      },
    },
    fx: { driver: "fx", enabled: true, config: { binaryPath: "/scrubbed/fx" } },
    registry_agent: {
      driver: "acpRegistry",
      displayName: "Registry agent",
      enabled: true,
      config: { source: "registry", agentId: "devin" },
    },
    morph_pi: {
      driver: "pi",
      displayName: "Pi (Morph)",
      enabled: true,
      environment: [
        { name: "MORPH_BASE", value: "plain", sensitive: false },
        { name: "MORPH_KEY", value: "SECRET-LITERAL-SENSITIVE", sensitive: true },
      ],
    },
  });
  const opencode = settings.providerInstances.opencode as { config: Record<string, unknown> };
  opencode.config.serverPassword = "SECRET-VALUE-OPENCODE";
  opencode.config.homePath = "/home/someone/.t3/opencode-home";
  settings.secretProviders = {
    onepassword: { kind: "onepassword", label: "1Password" },
  };
  return settings;
};

const at = <T>(
  record: Readonly<Record<string, T>> | Readonly<Record<never, T>>,
  id: string,
): T | undefined => (record as Readonly<Record<string, T>>)[id];

const emptyCurrent = (overrides: Partial<CurrentSettings> = {}): CurrentSettings => ({
  providerInstances: {},
  favorites: null,
  providerModelPreferences: null,
  defaultModelSelection: null,
  fallbackModelSelection: null,
  textGenerationModelSelection: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection,
  textGenerators: {},
  ...overrides,
});

const plan = (
  overrides: {
    current?: CurrentSettings;
    source?: unknown;
    recorded?: Record<string, string>;
    overwrite?: ReadonlyArray<string>;
  } = {},
) =>
  buildPlan({
    source: overrides.source ?? source(),
    current: overrides.current ?? emptyCurrent(),
    recorded: overrides.recorded ?? {},
    overwrite: new Set(overrides.overwrite ?? []),
  });

describe("adopting T3 Code's provider setup", () => {
  it("copies every driver kind in the Lewis fixture with its enabled flag", () => {
    const result = plan();
    const instances = result.writes.instances;
    expect(Object.keys(instances).toSorted()).toEqual(
      [
        "antigravity",
        "claudeAgent",
        "codex",
        "custom_acp_a",
        "custom_acp_b",
        "cursor",
        "devin",
        "fx",
        "grok",
        "kiro",
        "morph_pi",
        "muse",
        "opencode",
        "pi",
        "registry_agent",
      ].toSorted(),
    );
    const drivers = new Set<string>(Object.values(instances).map((instance) => instance.driver));
    for (const driver of [
      "codex",
      "claudeAgent",
      "cursor",
      "grok",
      "opencode",
      "pi",
      "acpRegistry",
      "kiro",
      "muse",
      "antigravity",
      "fx",
    ]) {
      expect(drivers.has(driver)).toBe(true);
    }
    expect(instances.kiro?.enabled).toBe(false);
    expect(instances.devin).toMatchObject({
      driver: "acpRegistry",
      displayName: "Devin",
      enabled: true,
      config: { source: "local" },
    });
    expect(instances.custom_acp_b?.environment).toEqual([
      { name: "CUSTOM_PROFILE_VERSION", value: "", sensitive: false },
    ]);
    expect(instances.codex?.config).toMatchObject({ binaryPath: "/scrubbed/binaryPath" });
    expect(instances.cursor?.config).toMatchObject({ apiEndpoint: "https://scrubbed.invalid" });
    expect(instances.fx?.config).toMatchObject({ binaryPath: "/scrubbed/fx" });
    expect(result.items.every((item) => item.status === "add")).toBe(true);
  });

  it("copies favorites and model preferences", () => {
    const result = plan();
    expect(result.writes.favorites?.map((entry) => entry.provider)).toEqual(["devin", "pi"]);
    expect(Object.keys(result.writes.providerModelPreferences ?? {}).toSorted()).toEqual([
      "claudeAgent",
      "cursor",
      "custom_acp_a",
      "custom_acp_b",
    ]);
    expect(result.items.filter((item) => item.kind === "model-preferences")).toHaveLength(4);
  });

  it("never writes a secret value and lists each secret slot to re-enter", () => {
    const result = plan();
    const written = JSON.stringify(result.writes);
    for (const secret of SECRETS) expect(written).not.toContain(secret);
    const slots = result.reentry.map((entry) => `${entry.itemKey}/${entry.field}/${entry.kind}`);
    expect(slots).toContain("provider:pi/MORPH_API_KEY/environment");
    expect(slots).toContain("provider:morph_pi/MORPH_KEY/environment");
    expect(slots).toContain("provider:claudeAgent/ANTHROPIC_API_KEY/environment");
    expect(slots).toContain("provider:claudeAgent/CLAUDE_FLAVOR/environment");
    expect(slots).toContain("provider:claudeAgent/apiKey/config");
    expect(slots).toContain("provider:kiro/KIRO_ACCESS/secret-reference");
    expect(slots).toContain("provider:opencode/serverPassword/config");
    expect(slots).toContain("provider:muse/apiEndpoint/config");
    expect(slots).toContain("provider:antigravity/mcpServers/config");
    expect(result.writes.instances.antigravity?.config).toBeUndefined();
    expect(result.writes.instances.claudeAgent?.environment).toEqual([
      { name: "ANTHROPIC_API_KEY", value: "", sensitive: false },
      { name: "CLAUDE_FLAVOR", value: "", sensitive: false },
    ]);
    expect(JSON.stringify(result.reentry)).not.toContain("op://");
  });

  it("withholds credentials hiding behind benign names and lists them to re-enter", () => {
    const planted = source() as { providerInstances: Record<string, unknown> };
    planted.providerInstances.credential_carrier = {
      driver: "codex",
      enabled: true,
      environment: [
        {
          name: "ENDPOINT",
          value: "https://api.example.test/?token=SYNTH-QUERY-CRED",
          sensitive: false,
        },
        { name: "SEED", value: "sk-SYNTH1234abcdefXYZ", sensitive: false },
        { name: "REGION", value: "iad1", sensitive: false },
      ],
      config: {
        binaryPath: "/scrubbed/codex",
        headers: { Authorization: "Bearer SYNTH-HEADER-CRED", "X-Tenant": "blue" },
        endpoint: "https://api.example.test/?key=SYNTH-KEY-CRED",
      },
    };
    const result = plan({ source: planted });
    const written = JSON.stringify(result.writes);
    expect(written).not.toContain("SYNTH-QUERY-CRED");
    expect(written).not.toContain("SYNTH-HEADER-CRED");
    expect(written).not.toContain("SYNTH-KEY-CRED");
    expect(written).not.toContain("sk-SYNTH1234abcdefXYZ");
    const slots = result.reentry.map((entry) => `${entry.itemKey}/${entry.field}/${entry.kind}`);
    expect(slots).toContain("provider:credential_carrier/ENDPOINT/environment");
    expect(slots).toContain("provider:credential_carrier/SEED/environment");
    expect(slots).toContain("provider:credential_carrier/REGION/environment");
    expect(slots).toContain("provider:credential_carrier/headers/config");
    expect(slots).toContain("provider:credential_carrier/endpoint/config");
    expect(result.writes.instances.credential_carrier?.environment).toEqual([
      { name: "ENDPOINT", value: "", sensitive: false },
      { name: "SEED", value: "", sensitive: false },
      { name: "REGION", value: "", sensitive: false },
    ]);
    expect(result.writes.instances.credential_carrier?.config).toEqual({
      binaryPath: "/scrubbed/codex",
    });
  });

  it("withholds free-form arguments and URLs that can carry a short credential", () => {
    const planted = source() as { providerInstances: Record<string, unknown> };
    planted.providerInstances.args_carrier = {
      driver: "claudeAgent",
      enabled: true,
      config: { launchArgs: "--verbose --api-key=k9Xq2Lp7" },
    };
    planted.providerInstances.split_flag_carrier = {
      driver: "claudeAgent",
      enabled: true,
      config: { launchArgs: "--api-key k9Xq2Lp7" },
    };
    planted.providerInstances.plain_args = {
      driver: "claudeAgent",
      enabled: true,
      config: { launchArgs: "--verbose" },
    };
    const result = plan({ source: planted });
    const written = JSON.stringify(result.writes);
    expect(written).not.toContain("k9Xq2Lp7");
    const slots = result.reentry.map((entry) => `${entry.itemKey}/${entry.field}/${entry.kind}`);
    expect(slots).toContain("provider:args_carrier/launchArgs/config");
    expect(slots).toContain("provider:split_flag_carrier/launchArgs/config");
    expect(result.writes.instances.plain_args?.config).toMatchObject({ launchArgs: "--verbose" });
  });

  it("withholds tuple-form headers, credentials split across env values, and unknown config", () => {
    const planted = source() as { providerInstances: Record<string, unknown> };
    planted.providerInstances.tuple_carrier = {
      driver: "codex",
      enabled: true,
      environment: [
        { name: "PART_A", value: "sk-SYNTH-a", sensitive: false },
        { name: "PART_B", value: "-SYNTH-b", sensitive: false },
      ],
      config: {
        binaryPath: "/scrubbed/codex",
        headers: [
          ["Authorization", "SYNTH-TUPLE-CRED"],
          ["X-Tenant", "blue"],
        ],
        mystery: { opaque: "not-cred-shaped" },
      },
    };
    const result = plan({ source: planted });
    const written = JSON.stringify(result.writes);
    expect(written).not.toContain("SYNTH-TUPLE-CRED");
    expect(written).not.toContain("sk-SYNTH-a");
    expect(written).not.toContain("-SYNTH-b");
    expect(written).not.toContain("not-cred-shaped");
    const slots = result.reentry.map((entry) => `${entry.itemKey}/${entry.field}/${entry.kind}`);
    expect(slots).toContain("provider:tuple_carrier/PART_A/environment");
    expect(slots).toContain("provider:tuple_carrier/PART_B/environment");
    expect(slots).toContain("provider:tuple_carrier/headers/config");
    expect(slots).toContain("provider:tuple_carrier/mystery/config");
    expect(result.writes.instances.tuple_carrier?.config).toEqual({
      binaryPath: "/scrubbed/codex",
    });
    expect(result.writes.instances.tuple_carrier?.environment).toEqual([
      { name: "PART_A", value: "", sensitive: false },
      { name: "PART_B", value: "", sensitive: false },
    ]);
  });

  it("withholds a non-object provider config envelope", () => {
    const planted = source() as { providerInstances: Record<string, unknown> };
    planted.providerInstances.opaque_config = {
      driver: "codex",
      enabled: true,
      config: [["Authorization", "SYNTH-ENVELOPE-CRED"]],
    };
    const result = plan({ source: planted });
    expect(JSON.stringify(result.writes)).not.toContain("SYNTH-ENVELOPE-CRED");
    expect(result.writes.instances.opaque_config?.config).toBeUndefined();
    expect(result.reentry.map((entry) => `${entry.itemKey}/${entry.field}`)).toContain(
      "provider:opaque_config/config",
    );
  });

  it("does not copy secret providers and says why", () => {
    const result = plan();
    expect(result.notCopied.map((entry) => entry.name)).toContain("secretProviders");
    expect(result.notes.join(" ")).toContain(".mcp.json");
    expect(result.notes.join(" ")).toContain("data directory");
  });

  it("skips a provider instance that does not match the schema", () => {
    const broken = source() as { providerInstances: Record<string, unknown> };
    broken.providerInstances["bad id!"] = { driver: "codex" };
    broken.providerInstances.nodriver = { enabled: true };
    const result = plan({ source: broken });
    expect(result.notCopied.map((entry) => entry.name)).toEqual(
      expect.arrayContaining(["bad id!", "nodriver"]),
    );
  });

  it("is idempotent: a second plan over the adopted state changes nothing", () => {
    const first = plan();
    const adopted = emptyCurrent({
      providerInstances: first.writes.instances,
      favorites: first.writes.favorites ?? null,
      providerModelPreferences:
        (first.writes.providerModelPreferences as CurrentSettings["providerModelPreferences"]) ??
        null,
    });
    const second = plan({ current: adopted, recorded: first.writes.records });
    expect(second.items.every((item) => item.status === "unchanged")).toBe(true);
    expect(Object.keys(second.writes.instances)).toEqual([]);
    expect(second.writes.favorites).toBeUndefined();
    expect(second.writes.providerModelPreferences).toBeUndefined();
  });

  it("never overwrites a Wheelhouse change without being told to", () => {
    const first = plan();
    const changed = {
      ...first.writes.instances,
      devin: {
        ...first.writes.instances.devin!,
        config: { source: "local", commandPath: "/wheelhouse/devin", commandArgs: [] },
      },
    };
    const current = emptyCurrent({ providerInstances: changed });
    const held = plan({ current, recorded: first.writes.records });
    expect(held.items.find((item) => item.key === "provider:devin")?.status).toBe("conflict");
    expect(held.writes.instances.devin).toBeUndefined();

    const forced = plan({ current, recorded: first.writes.records, overwrite: ["provider:devin"] });
    expect(forced.items.find((item) => item.key === "provider:devin")?.status).toBe("overwrite");
    expect(forced.writes.instances.devin?.config).toMatchObject({ source: "local" });
    expect(forced.writes.instances.devin?.config).not.toMatchObject({
      commandPath: "/wheelhouse/devin",
    });
  });

  it("follows T3 when the Wheelhouse copy is unchanged since the last adoption, and keeps Wheelhouse's own secrets", () => {
    const first = plan();
    const wheelhousePi = {
      ...first.writes.instances.pi!,
      environment: [{ name: "MORPH_API_KEY", value: "wheelhouse-entered", sensitive: true }],
    };
    const current = emptyCurrent({
      providerInstances: { ...first.writes.instances, pi: wheelhousePi } as never,
    });
    const moved = source() as { providerInstances: Record<string, { enabled?: boolean }> };
    moved.providerInstances.pi!.enabled = false;
    const result = plan({ current, source: moved, recorded: first.writes.records });
    expect(result.items.find((item) => item.key === "provider:pi")?.status).toBe("update");
    expect(result.writes.instances.pi?.enabled).toBe(false);
    expect(result.writes.instances.pi?.environment).toEqual([
      { name: "MORPH_API_KEY", value: "wheelhouse-entered", sensitive: true },
    ]);
  });

  it("treats a stock default instance in Wheelhouse as untouched", () => {
    const current = emptyCurrent({
      providerInstances: { codex: { driver: "codex" } } as never,
    });
    const result = plan({ current });
    expect(result.items.find((item) => item.key === "provider:codex")?.status).toBe("add");
  });

  it("adds only the favorites Wheelhouse lacks and never removes one", () => {
    const current = emptyCurrent({
      favorites: [{ provider: "own" as never, model: "mine" }],
    });
    const result = plan({ current });
    expect(result.writes.favorites?.map((entry) => `${entry.provider}/${entry.model}`)).toEqual([
      "own/mine",
      "devin/vendor/model-1",
      "pi/vendor/model-2",
    ]);
  });

  it("copies a model selection only when it names a provider that exists here", () => {
    const withSelections = {
      ...source(),
      defaultModelSelection: { instanceId: "devin", model: "swe-2-high" },
      fallbackModelSelection: { instanceId: "missing", model: "x" },
    };
    const result = plan({ source: withSelections });
    expect(result.writes.selections).toMatchObject({
      defaultModelSelection: { instanceId: "devin", model: "swe-2-high" },
    });
    expect(result.notCopied.map((entry) => entry.name)).toContain("fallbackModelSelection");
  });

  it("copies a text generator without its API key", () => {
    const withGenerator = {
      ...source(),
      textGenerators: {
        titles: {
          kind: "openaiCompatible",
          label: "Titles",
          baseUrl: "https://api.scrubbed.invalid/v1",
          apiKey: "SECRET-LITERAL-SENSITIVE",
          enabled: true,
        },
      },
    };
    const result = plan({ source: withGenerator });
    expect(result.writes.textGenerators.titles).toMatchObject({
      kind: "openaiCompatible",
      apiKey: "",
    });
    expect(JSON.stringify(result.writes)).not.toContain("SECRET-LITERAL-SENSITIVE");
    expect(result.reentry.map((entry) => `${entry.itemKey}/${entry.field}`)).toContain(
      "generator:titles/apiKey",
    );
  });
});

const serviceLayer = (settings: Partial<ServerSettings>, home: string) =>
  layer.pipe(
    Layer.provideMerge(ServerSettingsService.layerTest(settings as never)),
    Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "wh-adopt-" })),
    Layer.provideMerge(Layer.succeed(HostProcess.HomeDirectory, home)),
    Layer.provideMerge(NodeServices.layer),
  );

const withHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "wh-adopt-home-" });
  const userdata = path.join(home, ".t3", "userdata");
  yield* fs.makeDirectory(userdata, { recursive: true });
  yield* fs.writeFileString(path.join(userdata, "settings.json"), JSON.stringify(source()));
  yield* fs.writeFileString(
    path.join(userdata, "server-runtime.json"),
    JSON.stringify({ version: 1, pid: process.pid, port: 3773, origin: "http://127.0.0.1:3773" }),
  );
  return { home, userdata, settingsPath: path.join(userdata, "settings.json") };
});

describe("the adoption service", () => {
  it.effect(
    "finds T3 Nightly's settings, applies once and reports nothing to do the second time",
    () =>
      Effect.gen(function* () {
        const { home } = yield* withHome;
        const result = yield* Effect.gen(function* () {
          const adopt = yield* AdoptT3;
          const settings = yield* ServerSettingsService;
          const before = yield* adopt.status;
          const first = yield* adopt.apply({});
          const afterFirst = yield* settings.getSettings;
          const second = yield* adopt.apply({});
          const status = yield* adopt.status;
          return { before, first, afterFirst, second, status };
        }).pipe(Effect.provide(serviceLayer({}, home)));

        expect(result.before.source.found).toBe(true);
        expect(result.before.firstRunPending).toBe(true);
        if (result.before.source.found) {
          expect(result.before.source.link).toMatchObject({
            origin: "http://127.0.0.1:3773",
            running: true,
          });
        }
        expect(result.first.written).toContain("provider:devin");
        expect(Object.keys(result.afterFirst.providerInstances)).toContain("custom_acp_b");
        expect(at(result.afterFirst.providerInstances, "devin")).toMatchObject({
          displayName: "Devin",
        });
        expect(result.afterFirst.favorites?.length).toBe(2);
        expect(result.second.written).toEqual([]);
        expect(result.second.items.every((item) => item.status === "unchanged")).toBe(true);
        expect(result.status.firstRunPending).toBe(false);
        expect(result.status.adoptedAt).not.toBeNull();
        expect(result.status.reentry.length).toBeGreaterThan(0);
        expect(JSON.stringify(result.status)).not.toContain("SECRET-");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("holds a Wheelhouse edit back and writes it only on request", () =>
    Effect.gen(function* () {
      const { home } = yield* withHome;
      const result = yield* Effect.gen(function* () {
        const adopt = yield* AdoptT3;
        const settings = yield* ServerSettingsService;
        yield* adopt.apply({});
        const current = yield* settings.getSettings;
        yield* settings.updateProviderInstance({
          operation: "upsert",
          instanceId: "codex" as never,
          instance: {
            ...at(current.providerInstances, "codex")!,
            config: { binaryPath: "/wheelhouse/codex" },
          },
        });
        const held = yield* adopt.apply({});
        const keptValue = at((yield* settings.getSettings).providerInstances, "codex")?.config;
        const forced = yield* adopt.apply({ overwrite: ["provider:codex"] });
        const forcedValue = at((yield* settings.getSettings).providerInstances, "codex")?.config;
        return { held, keptValue, forced, forcedValue };
      }).pipe(Effect.provide(serviceLayer({}, home)));

      expect(result.held.skippedConflicts).toEqual(["provider:codex"]);
      expect(result.keptValue).toMatchObject({ binaryPath: "/wheelhouse/codex" });
      expect(result.forced.written).toContain("provider:codex");
      expect(result.forcedValue).toMatchObject({ binaryPath: "/scrubbed/binaryPath" });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses to adopt from its own settings or a file with the wrong name", () =>
    Effect.gen(function* () {
      const { home, userdata } = yield* withHome;
      const path = yield* Path.Path;
      const failure = yield* Effect.gen(function* () {
        const adopt = yield* AdoptT3;
        return yield* adopt
          .preview({ sourcePath: path.join(userdata, "other.json") })
          .pipe(Effect.flip);
      }).pipe(Effect.provide(serviceLayer({}, home)));
      expect(failure.reason).toBe("bad-source-path");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("reports no source when T3 Code has never run here", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "wh-adopt-empty-" });
      const status = yield* Effect.gen(function* () {
        const adopt = yield* AdoptT3;
        return yield* adopt.status;
      }).pipe(Effect.provide(serviceLayer({}, home)));
      expect(status.source.found).toBe(false);
      expect(status.firstRunPending).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
