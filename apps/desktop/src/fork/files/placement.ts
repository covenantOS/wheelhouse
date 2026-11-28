/**
 * Smart download placement. Client, project and kind each take the
 * first source with an opinion: agent intent, taught rules, origin client, open Flow task, MIME and
 * name. A rule with no name pattern and no MIME is origin-wide: its `kind` is ignored.
 */
import {
  GENERAL_PROJECT_FOLDER,
  PERSONAL_CLIENT_FOLDER,
  fileKindFromName,
  type DownloadIntent,
  type DownloadPlacementReason,
  type DownloadRule,
  type FileKind,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

export interface PlacementContext {
  readonly name: string;
  readonly mime: string | null;
  readonly origin: string | null;
  readonly intent: DownloadIntent | null;
  readonly rules: ReadonlyArray<DownloadRule>;
  readonly originClient: string | null;
  readonly flow: { readonly client: string | null; readonly project: string | null } | null;
  readonly root: string;
  readonly date: string;
  readonly join: (...parts: string[]) => string;
}

export interface PlacementDecision {
  readonly path: string;
  readonly client: string | null;
  readonly project: string | null;
  readonly kind: FileKind;
  readonly reason: DownloadPlacementReason;
}

const REASON_RANK: ReadonlyArray<DownloadPlacementReason> = [
  "intent",
  "rule",
  "origin-client",
  "flow-task",
  "mime",
  "default",
];

export const safeFolderName = (value: string): string =>
  value
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[. ]+|[. ]+$/g, "")
    .slice(0, 120);

export const safeFileName = (value: string): string => {
  const base = value.split(/[\\/]/).pop() ?? value;
  const cleaned = base
    .replace(/[<>:"|?*\x00-\x1f]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[. ]+/, "")
    .trim();
  const named = cleaned === "" ? "download" : cleaned;
  if (named.length <= 160) return named;
  const dot = named.lastIndexOf(".");
  const ext = dot > 0 && named.length - dot <= 12 ? named.slice(dot) : "";
  return `${named.slice(0, 160 - ext.length)}${ext}`;
};

const globToRegExp = (pattern: string): RegExp =>
  new RegExp(
    `^${pattern
      .split("*")
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*")}$`,
    "i",
  );

const specificity = (rule: DownloadRule): number =>
  Number(rule.origin !== null) * 2 +
  Number(rule.namePattern !== null) * 2 +
  Number(rule.mime !== null);

/** Every rule whose origin, name pattern and MIME match this download, most specific first. */
const matchingRules = (
  rules: ReadonlyArray<DownloadRule>,
  file: { readonly name: string; readonly mime: string | null; readonly origin: string | null },
): ReadonlyArray<DownloadRule> =>
  rules
    .filter((rule) => {
      if (rule.origin !== null && rule.origin !== file.origin) return false;
      if (rule.namePattern !== null && !globToRegExp(rule.namePattern).test(file.name))
        return false;
      if (
        rule.mime !== null &&
        !(file.mime ?? "").toLowerCase().startsWith(rule.mime.toLowerCase())
      ) {
        return false;
      }
      return true;
    })
    .toSorted((a, b) => specificity(b) - specificity(a) || b.createdAt.localeCompare(a.createdAt));

/** The most specific matching rule, or null. */
export const matchRule = (
  rules: ReadonlyArray<DownloadRule>,
  file: { readonly name: string; readonly mime: string | null; readonly origin: string | null },
): DownloadRule | null => matchingRules(rules, file)[0] ?? null;

export const decidePlacement = (context: PlacementContext): PlacementDecision => {
  const name = safeFileName(context.name);
  const matched = matchingRules(context.rules, {
    name,
    mime: context.mime,
    origin: context.origin,
  });
  const clientRule = matched.find((rule) => rule.client !== null) ?? null;
  const projectRule = matched.find((rule) => rule.project !== null) ?? null;
  const kindRule = matched.find((rule) => rule.namePattern !== null || rule.mime !== null) ?? null;
  const intent = context.intent;
  const sources: DownloadPlacementReason[] = [];

  let client: string | null = null;
  if (intent?.client != null) {
    client = intent.client;
    sources.push("intent");
  } else if (clientRule !== null) {
    client = clientRule.client;
    sources.push("rule");
  } else if (context.originClient !== null) {
    client = context.originClient;
    sources.push("origin-client");
  } else if (context.flow?.client != null) {
    client = context.flow.client;
    sources.push("flow-task");
  }

  let project: string | null = null;
  if (intent?.project != null) {
    project = intent.project;
    sources.push("intent");
  } else if (projectRule !== null) {
    project = projectRule.project;
    sources.push("rule");
  } else if (
    context.flow?.project != null &&
    (client === null || context.flow.client === null || context.flow.client === client)
  ) {
    project = context.flow.project;
    sources.push("flow-task");
  }

  let kind: FileKind;
  if (intent?.kind != null) {
    kind = intent.kind;
    sources.push("intent");
  } else if (kindRule !== null) {
    kind = kindRule.kind;
    sources.push("rule");
  } else {
    kind = fileKindFromName(name, context.mime);
    sources.push(kind === "Other" ? "default" : "mime");
  }

  const reason = REASON_RANK.find((candidate) => sources.includes(candidate)) ?? "default";
  const clientFolder = safeFolderName(client ?? "") || PERSONAL_CLIENT_FOLDER;
  const projectFolder = safeFolderName(project ?? "") || GENERAL_PROJECT_FOLDER;
  return {
    path: context.join(context.root, clientFolder, projectFolder, kind, `${context.date} ${name}`),
    client,
    project,
    kind,
    reason,
  };
};

/** Appends " (2)", " (3)" before the extension until `exists` says the path is free. */
export const uniquePath = async (
  path: string,
  exists: (candidate: string) => Promise<boolean>,
): Promise<string> => {
  if (!(await exists(path))) return path;
  const dot = path.lastIndexOf(".");
  const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const hasExt = dot > slash + 1;
  const stem = hasExt ? path.slice(0, dot) : path;
  const ext = hasExt ? path.slice(dot) : "";
  for (let n = 2; n < 1_000; n += 1) {
    const candidate = `${stem} (${n})${ext}`;
    if (!(await exists(candidate))) return candidate;
  }
  return `${stem} (${DateTime.toEpochMillis(DateTime.nowUnsafe())})${ext}`;
};

export interface MoveRequest {
  readonly file: {
    readonly name: string;
    readonly mime: string | null;
    readonly origin: string | null;
  };
  readonly from: {
    readonly client: string | null;
    readonly project: string | null;
    readonly kind: FileKind;
  };
  readonly to: DownloadIntent;
}

/**
 * What a "Move" teaches. Changing the client or project teaches an origin-wide rule for that site.
 * Changing only the kind teaches a rule for that file type (`*.pdf`) from that site, so it never
 * recolours everything from the site.
 */
export const ruleFromMove = (
  request: MoveRequest,
  id: DownloadRule["id"],
  createdAt: string,
): DownloadRule | null => {
  const clientChanged = request.to.client !== null && request.to.client !== request.from.client;
  const projectChanged = request.to.project !== null && request.to.project !== request.from.project;
  const kindChanged = request.to.kind !== null && request.to.kind !== request.from.kind;
  if (!clientChanged && !projectChanged && !kindChanged) return null;
  const ext = /\.([a-z0-9]{1,8})$/i.exec(request.file.name)?.[1]?.toLowerCase() ?? null;
  if (!clientChanged && !projectChanged) {
    return {
      id,
      origin: request.file.origin as DownloadRule["origin"],
      namePattern: ext === null ? null : `*.${ext}`,
      mime: ext === null ? request.file.mime : null,
      client: null,
      project: null,
      kind: request.to.kind ?? request.from.kind,
      createdAt: createdAt as DownloadRule["createdAt"],
    };
  }
  return {
    id,
    origin: request.file.origin as DownloadRule["origin"],
    namePattern: null,
    mime: null,
    client: clientChanged ? request.to.client : null,
    project: projectChanged ? request.to.project : null,
    kind: request.to.kind ?? request.from.kind,
    createdAt: createdAt as DownloadRule["createdAt"],
  };
};
