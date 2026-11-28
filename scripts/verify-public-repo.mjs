#!/usr/bin/env node
/**
 * Public repository integrity verifier for Wheelhouse by Keystone (Apache 2.0, upstream MIT
 * attribution, standard GitHub-hosted workflows, and zero disallowed SDK deps).
 */
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const scriptDir = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const repoRoot = NodePath.resolve(scriptDir, "..");

const ALLOWED_STANDARD_RUNNERS = new Set([
  "ubuntu-latest",
  "ubuntu-24.04",
  "ubuntu-22.04",
  "windows-latest",
  "windows-2025",
  "windows-2022",
  "macos-latest",
  "macos-15",
  "macos-14",
]);
const SKIP_DIRS = new Set([".git", ".repos", ".t3", "dist", "dist-electron", "node_modules"]);

const fail = (message) => {
  console.error(`verify-public-repo: FAIL: ${message}`);
  process.exit(1);
};

const tryLoadWorkspaceYaml = () => {
  for (const anchor of ["packages/shared/package.json", "package.json"]) {
    const absAnchor = NodePath.join(repoRoot, anchor);
    if (!NodeFS.existsSync(absAnchor)) continue;
    try {
      const req = NodeModule.createRequire(absAnchor);
      const yamlMod = req("yaml");
      if (typeof yamlMod?.parse === "function") {
        return yamlMod;
      }
    } catch {
      // Fallback parser handles bare source checkouts without node_modules.
    }
  }
  return null;
};

/**
 * Minimal strict YAML parser fallback for GitHub Actions workflow files when `node_modules` is
 * absent (e.g., bare export smoke checks). Rejects tabs in indentation and unclosed quotes.
 */
const parseSimpleYaml = (source) => {
  const rawLines = source.split(/\r?\n/);

  const stripComment = (line) => {
    let quote = null;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (quote !== null) {
        if (ch === "\\" && quote === '"') {
          i += 1;
          continue;
        }
        if (ch === quote) quote = null;
      } else {
        if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
          return line.slice(0, i);
        }
      }
    }
    if (quote !== null) {
      throw new Error(`Unclosed ${quote} string in YAML line: ${line.trim()}`);
    }
    return line;
  };

  const parseScalar = (rawValue) => {
    const trimmed = rawValue.trim();
    if (trimmed === "" || trimmed === "null" || trimmed === "~") return null;
    if (trimmed === "true") return true;
    if (trimmed === "false") return false;
    if (/^-?\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10);
    if (/^-?\d+\.\d+$/.test(trimmed)) return Number.parseFloat(trimmed);
    if (
      (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'"))
    ) {
      return trimmed.slice(1, -1);
    }
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      const inner = trimmed.slice(1, -1).trim();
      if (inner.length === 0) return [];
      return inner.split(",").map((item) => parseScalar(item));
    }
    return trimmed;
  };

  const tokens = [];
  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const rawLine = rawLines[idx];
    const leadingMatch = /^([ \t]*)/.exec(rawLine);
    const leading = leadingMatch ? leadingMatch[1] : "";
    if (leading.includes("\t")) {
      throw new Error(`Tab indentation is invalid in YAML at line ${idx + 1}.`);
    }
    const stripped = stripComment(rawLine).trimEnd();
    if (stripped.trim().length === 0) continue;
    tokens.push({
      lineNumber: idx + 1,
      indent: leading.length,
      content: stripped.slice(leading.length),
    });
  }

  let cursor = 0;

  const consumeBlockScalar = (parentIndent) => {
    const lines = [];
    let blockIndent = null;
    while (cursor < tokens.length) {
      const next = tokens[cursor];
      if (next.indent <= parentIndent) break;
      if (blockIndent === null) blockIndent = next.indent;
      lines.push(next.content);
      cursor += 1;
    }
    return lines.join("\n");
  };

  const splitKeyValue = (text) => {
    let quote = null;
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (quote !== null) {
        if (ch === "\\" && quote === '"') {
          i += 1;
          continue;
        }
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ":" && (i + 1 === text.length || text[i + 1] === " ")) {
        const key = text
          .slice(0, i)
          .trim()
          .replace(/^['"]|['"]$/g, "");
        const rest = text.slice(i + 1).trim();
        return { key, rest };
      }
    }
    return null;
  };

  const parseBlock = (minIndent) => {
    if (cursor >= tokens.length) return null;
    const first = tokens[cursor];
    if (first.indent < minIndent) return null;
    if (first.content.startsWith("- ") || first.content === "-") {
      return parseSequence(first.indent);
    }
    return parseMapping(first.indent);
  };

  const parseSequence = (seqIndent) => {
    const arr = [];
    while (cursor < tokens.length) {
      const tok = tokens[cursor];
      if (tok.indent < seqIndent) break;
      if (tok.indent > seqIndent || !(tok.content.startsWith("- ") || tok.content === "-")) {
        break;
      }
      const afterDash = tok.content === "-" ? "" : tok.content.slice(2).trim();
      cursor += 1;
      if (afterDash.length === 0) {
        arr.push(parseBlock(seqIndent + 1));
        continue;
      }
      const kv = splitKeyValue(afterDash);
      if (kv !== null) {
        const obj = {};
        if (kv.rest === "|" || kv.rest === ">" || kv.rest === ">-" || kv.rest === "|-") {
          obj[kv.key] = consumeBlockScalar(seqIndent);
        } else if (kv.rest.length === 0) {
          obj[kv.key] = parseBlock(seqIndent + 2);
        } else {
          obj[kv.key] = parseScalar(kv.rest);
        }
        while (cursor < tokens.length && tokens[cursor].indent > seqIndent) {
          const nestedIndent = tokens[cursor].indent;
          const nested = parseMapping(nestedIndent);
          Object.assign(obj, nested);
        }
        arr.push(obj);
      } else {
        arr.push(parseScalar(afterDash));
      }
    }
    return arr;
  };

  const parseMapping = (mapIndent) => {
    const obj = {};
    while (cursor < tokens.length) {
      const tok = tokens[cursor];
      if (tok.indent < mapIndent) break;
      if (tok.indent > mapIndent) {
        throw new Error(`Unexpected indentation at line ${tok.lineNumber}.`);
      }
      if (tok.content.startsWith("- ") || tok.content === "-") break;
      const kv = splitKeyValue(tok.content);
      if (kv === null) {
        throw new Error(`Expected key: value mapping at line ${tok.lineNumber}: ${tok.content}`);
      }
      cursor += 1;
      if (kv.rest === "|" || kv.rest === ">" || kv.rest === ">-" || kv.rest === "|-") {
        obj[kv.key] = consumeBlockScalar(mapIndent);
      } else if (kv.rest.length === 0) {
        if (cursor < tokens.length && tokens[cursor].indent > mapIndent) {
          obj[kv.key] = parseBlock(tokens[cursor].indent);
        } else if (
          cursor < tokens.length &&
          tokens[cursor].indent === mapIndent &&
          (tokens[cursor].content.startsWith("- ") || tokens[cursor].content === "-")
        ) {
          obj[kv.key] = parseSequence(mapIndent);
        } else {
          obj[kv.key] = null;
        }
      } else {
        obj[kv.key] = parseScalar(kv.rest);
      }
    }
    return obj;
  };

  return parseBlock(0);
};

const yamlLib = tryLoadWorkspaceYaml();
const parseYaml = (raw) => (yamlLib !== null ? yamlLib.parse(raw) : parseSimpleYaml(raw));

const resolveJobRunners = (runsOn, job) => {
  if (typeof runsOn !== "string" && !Array.isArray(runsOn)) {
    return [];
  }
  const rawList = Array.isArray(runsOn) ? runsOn : [runsOn];
  const matrix = job?.strategy?.matrix;
  const resolved = [];

  for (const entry of rawList) {
    if (typeof entry !== "string") {
      resolved.push(String(entry));
      continue;
    }
    const matrixExpr = /^\$\{\{\s*matrix\.([A-Za-z0-9_.-]+)\s*\}\}$/.exec(entry.trim());
    if (matrixExpr === null) {
      resolved.push(entry.trim());
      continue;
    }
    const key = matrixExpr[1];
    if (!matrix || typeof matrix !== "object") {
      fail(`Workflow job references matrix.${key} without a strategy.matrix definition.`);
    }
    if (Array.isArray(matrix[key])) {
      for (const value of matrix[key]) {
        resolved.push(String(value));
      }
    }
    if (Array.isArray(matrix.include)) {
      for (const row of matrix.include) {
        if (row && typeof row === "object" && key in row) {
          resolved.push(String(row[key]));
        }
      }
    }
  }
  return resolved;
};

const verifyLegalAndPolicyFiles = () => {
  const requiredFiles = ["LICENSE", "NOTICE", "TRADEMARK.md", ".github/SECURITY.md"];
  for (const relPath of requiredFiles) {
    const absPath = NodePath.join(repoRoot, relPath);
    if (!NodeFS.existsSync(absPath)) {
      fail(`Required file missing: ${relPath}`);
    }
    const content = NodeFS.readFileSync(absPath, "utf8");
    if (content.trim().length === 0) {
      fail(`Required file is empty: ${relPath}`);
    }
  }

  const licenseText = NodeFS.readFileSync(NodePath.join(repoRoot, "LICENSE"), "utf8").replace(
    /\s+/g,
    " ",
  );
  const requiredLicenseSnippets = [
    "Apache License",
    "Version 2.0",
    "TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION",
    "Grant of Copyright License",
    "Grant of Patent License",
    "END OF TERMS AND CONDITIONS",
  ];
  for (const snippet of requiredLicenseSnippets) {
    if (!licenseText.includes(snippet)) {
      fail(`LICENSE is missing required Apache 2.0 text: "${snippet}"`);
    }
  }

  const noticeText = NodeFS.readFileSync(NodePath.join(repoRoot, "NOTICE"), "utf8").replace(
    /\s+/g,
    " ",
  );
  const requiredNoticeSnippets = [
    "T3 Tools Inc.",
    "MIT License",
    "Permission is hereby granted, free of charge",
    "The above copyright notice and this permission notice shall be included",
    'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND',
    "IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE",
  ];
  for (const snippet of requiredNoticeSnippets) {
    if (!noticeText.includes(snippet)) {
      fail(`NOTICE is missing required upstream attribution text: "${snippet}"`);
    }
  }

  return requiredFiles;
};

const assertStaticWorkflowShell = (shellValue, location) => {
  if (shellValue === undefined) return;
  if (typeof shellValue !== "string" || shellValue.trim().length === 0) {
    fail(`${location}: shell must be a non-empty static string, got ${String(shellValue)}.`);
  }
  if (shellValue.includes("${{")) {
    fail(
      `${location}: dynamic GitHub Actions expression is forbidden in shell ("${shellValue}"). Use a static shell value such as bash or pwsh.`,
    );
  }
};

const verifyWorkflows = () => {
  const workflowsDir = NodePath.join(repoRoot, ".github/workflows");
  if (!NodeFS.existsSync(workflowsDir)) {
    fail("Missing .github/workflows directory.");
  }
  const entries = NodeFS.readdirSync(workflowsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(?:ya?ml)$/i.test(entry.name))
    .map((entry) => `.github/workflows/${entry.name}`)
    .toSorted();

  if (entries.length === 0) {
    fail("No workflow files found under .github/workflows/.");
  }

  const localActionsRef = [".github", "actions", ""].join("/");
  for (const relPath of entries) {
    const raw = NodeFS.readFileSync(NodePath.join(repoRoot, relPath), "utf8");
    if (/\bpull_request_target\b/.test(raw)) {
      fail(`${relPath}: pull_request_target is forbidden.`);
    }
    if (raw.includes(localActionsRef)) {
      fail(`${relPath}: local ./${localActionsRef} references are forbidden.`);
    }
    if (/blacksmith/i.test(raw)) {
      fail(`${relPath}: Blacksmith runner references are forbidden.`);
    }

    let doc;
    try {
      doc = parseYaml(raw);
    } catch (error) {
      fail(
        `${relPath}: invalid YAML syntax (${error instanceof Error ? error.message : String(error)}).`,
      );
    }
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
      fail(`${relPath}: parsed YAML root must be a mapping object.`);
    }

    assertStaticWorkflowShell(doc.defaults?.run?.shell, `${relPath}: defaults.run`);

    const triggers = doc.on;
    if (
      triggers &&
      ((typeof triggers === "string" && triggers === "pull_request_target") ||
        (Array.isArray(triggers) && triggers.includes("pull_request_target")) ||
        (typeof triggers === "object" &&
          !Array.isArray(triggers) &&
          "pull_request_target" in triggers))
    ) {
      fail(`${relPath}: trigger pull_request_target is forbidden.`);
    }

    const jobs = doc.jobs;
    if (
      !jobs ||
      typeof jobs !== "object" ||
      Array.isArray(jobs) ||
      Object.keys(jobs).length === 0
    ) {
      fail(`${relPath}: workflow must define non-empty jobs.`);
    }

    for (const [jobId, job] of Object.entries(jobs)) {
      if (!job || typeof job !== "object") {
        fail(`${relPath}: job "${jobId}" must be a mapping object.`);
      }
      assertStaticWorkflowShell(
        job.defaults?.run?.shell,
        `${relPath}: job "${jobId}" defaults.run`,
      );
      const runners = resolveJobRunners(job["runs-on"], job);
      if (runners.length === 0) {
        fail(`${relPath}: job "${jobId}" is missing runs-on.`);
      }
      for (const runner of runners) {
        if (!ALLOWED_STANDARD_RUNNERS.has(runner)) {
          fail(
            `${relPath}: job "${jobId}" uses non-standard runner "${runner}". Allowed: ${[...ALLOWED_STANDARD_RUNNERS].join(", ")}.`,
          );
        }
      }

      const steps = Array.isArray(job.steps) ? job.steps : [];
      for (let i = 0; i < steps.length; i += 1) {
        const step = steps[i];
        if (!step || typeof step !== "object") continue;
        assertStaticWorkflowShell(step.shell, `${relPath}: job "${jobId}" step ${i + 1}`);
        if (typeof step.uses === "string") {
          if (step.uses.startsWith("./")) {
            fail(
              `${relPath}: job "${jobId}" step ${i + 1} references local action "${step.uses}".`,
            );
          }
          if (step.uses.startsWith("actions/upload-artifact")) {
            const retention = step.with?.["retention-days"];
            if (
              typeof retention !== "number" ||
              !Number.isInteger(retention) ||
              retention < 1 ||
              retention > 3
            ) {
              fail(
                `${relPath}: job "${jobId}" step ${i + 1} (${step.uses}) must set retention-days between 1 and 3, got ${String(retention)}.`,
              );
            }
          }
        }
        if (step.with && typeof step.with === "object" && "retention-days" in step.with) {
          const retention = step.with["retention-days"];
          if (
            typeof retention !== "number" ||
            !Number.isInteger(retention) ||
            retention < 1 ||
            retention > 3
          ) {
            fail(
              `${relPath}: job "${jobId}" step ${i + 1} sets invalid retention-days=${String(retention)} (must be integer 1..3).`,
            );
          }
        }
      }
    }
  }

  return entries;
};

const verifyNoCursorSdkDependencies = () => {
  const disallowedPkg = ["@cursor", "sdk"].join("/");
  const packageJsonFiles = [];
  const walk = (dir) => {
    for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(NodePath.join(dir, entry.name));
      } else if (entry.isFile() && entry.name === "package.json") {
        packageJsonFiles.push(NodePath.join(dir, entry.name));
      }
    }
  };
  walk(repoRoot);

  const depFields = [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
    "overrides",
  ];
  const hits = [];

  for (const absPath of packageJsonFiles.toSorted()) {
    const relPath = NodePath.relative(repoRoot, absPath).replaceAll("\\", "/");
    let pkg;
    try {
      pkg = JSON.parse(NodeFS.readFileSync(absPath, "utf8"));
    } catch (error) {
      fail(`${relPath}: invalid JSON (${error instanceof Error ? error.message : String(error)}).`);
    }
    for (const field of depFields) {
      const section = pkg?.[field];
      if (section && typeof section === "object" && disallowedPkg in section) {
        hits.push(`${relPath} (${field})`);
      }
    }
    if (
      pkg?.pnpm?.overrides &&
      typeof pkg.pnpm.overrides === "object" &&
      disallowedPkg in pkg.pnpm.overrides
    ) {
      hits.push(`${relPath} (pnpm.overrides)`);
    }
  }

  if (hits.length > 0) {
    fail(`Disallowed ${disallowedPkg} dependency found in: ${hits.join(", ")}`);
  }

  return packageJsonFiles.length;
};

const legalFilesVerified = verifyLegalAndPolicyFiles();
const workflowsVerified = verifyWorkflows();
const packageJsonFilesChecked = verifyNoCursorSdkDependencies();

console.log(
  JSON.stringify(
    {
      ok: true,
      license: "Apache-2.0",
      yamlParser: yamlLib !== null ? "yaml" : "builtin-fallback",
      legalFilesVerified,
      workflowsVerified,
      packageJsonFilesChecked,
      cursorSdkDependencies: 0,
    },
    null,
    2,
  ),
);
