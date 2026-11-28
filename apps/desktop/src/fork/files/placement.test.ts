import { describe, expect, it } from "vite-plus/test";

import type { DownloadRule } from "@t3tools/contracts";

import {
  decidePlacement,
  matchRule,
  ruleFromMove,
  safeFileName,
  safeFolderName,
  uniquePath,
  type PlacementContext,
} from "./placement.ts";
import { makeRulesStore } from "./RulesStore.ts";

const posix = { join: (...parts: string[]) => parts.join("/") };
const win32 = { join: (...parts: string[]) => parts.join("\\") };

const rule = (overrides: Partial<DownloadRule>): DownloadRule => ({
  id: "rule_1" as DownloadRule["id"],
  origin: null,
  namePattern: null,
  mime: null,
  client: null,
  project: null,
  kind: "Other",
  createdAt: "2026-11-01T00:00:00.000Z" as DownloadRule["createdAt"],
  ...overrides,
});

const base = (overrides: Partial<PlacementContext> = {}): PlacementContext => ({
  name: "invoice-1042.pdf",
  mime: "application/pdf",
  origin: "https://app.quickbooks.test",
  intent: null,
  rules: [],
  originClient: null,
  flow: null,
  root: "/home/user/Wheelhouse Files",
  date: "2026-11-17",
  join: posix.join,
  ...overrides,
});

describe("decidePlacement", () => {
  it("files an unknown download under Personal/General by type", () => {
    expect(decidePlacement(base())).toEqual({
      path: "/home/user/Wheelhouse Files/Personal/General/Invoices/2026-11-17 invoice-1042.pdf",
      client: null,
      project: null,
      kind: "Invoices",
      reason: "mime",
    });
    expect(decidePlacement(base({ name: "notes", mime: null })).reason).toBe("default");
  });

  it("uses the page's client, then the open Flow task's project", () => {
    const byOrigin = decidePlacement(base({ originClient: "kincaid-electric" }));
    expect(byOrigin).toMatchObject({
      client: "kincaid-electric",
      project: null,
      reason: "origin-client",
    });
    const withFlow = decidePlacement(
      base({
        originClient: "kincaid-electric",
        flow: { client: "kincaid-electric", project: "Panel upgrade" },
      }),
    );
    expect(withFlow.path).toBe(
      "/home/user/Wheelhouse Files/kincaid-electric/Panel upgrade/Invoices/2026-11-17 invoice-1042.pdf",
    );
    const flowOnly = decidePlacement(
      base({ flow: { client: "westchase-painting", project: "Repaint" } }),
    );
    expect(flowOnly).toMatchObject({
      client: "westchase-painting",
      project: "Repaint",
      reason: "flow-task",
    });
  });

  it("ignores a Flow project that belongs to another client", () => {
    const result = decidePlacement(
      base({
        originClient: "kincaid-electric",
        flow: { client: "westchase-painting", project: "Repaint" },
      }),
    );
    expect(result.project).toBeNull();
  });

  it("lets the agent's stated intent win, field by field", () => {
    const result = decidePlacement(
      base({
        intent: { client: "tampa-ac", project: null, kind: "Contracts" },
        originClient: "kincaid-electric",
        flow: { client: "tampa-ac", project: "Install" },
      }),
    );
    expect(result).toMatchObject({
      client: "tampa-ac",
      project: "Install",
      kind: "Contracts",
      reason: "intent",
    });
  });

  it("applies taught rules: origin-wide ones give client and project, typed ones give kind", () => {
    const rules = [
      rule({
        id: "r1" as DownloadRule["id"],
        origin: "https://app.quickbooks.test" as DownloadRule["origin"],
        client: "kincaid-electric",
        project: "Books",
      }),
      rule({
        id: "r2" as DownloadRule["id"],
        origin: "https://app.quickbooks.test" as DownloadRule["origin"],
        namePattern: "statement-*.pdf",
        kind: "Reports",
      }),
    ];
    const plain = decidePlacement(base({ rules }));
    expect(plain).toMatchObject({
      client: "kincaid-electric",
      project: "Books",
      kind: "Invoices",
      reason: "rule",
    });
    const statement = decidePlacement(base({ rules, name: "statement-nov.pdf" }));
    expect(statement).toMatchObject({ client: "kincaid-electric", kind: "Reports" });
  });

  it("builds Windows paths with the platform join and sanitizes names", () => {
    const result = decidePlacement(
      base({
        name: "re:port<1>.pdf",
        root: "C:\\Users\\demo\\Wheelhouse Files",
        join: win32.join,
        originClient: "a/b",
      }),
    );
    expect(result.path).toBe(
      "C:\\Users\\demo\\Wheelhouse Files\\a b\\General\\Other\\2026-11-17 re port 1 .pdf",
    );
    expect(safeFileName("..\\..\\evil.exe")).toBe("evil.exe");
    expect(safeFileName("../../etc/passwd")).toBe("passwd");
    expect(safeFolderName(" ..con/fig ")).toBe("con fig");
    expect(safeFileName("x".repeat(300) + ".pdf").length).toBeLessThanOrEqual(160);
  });
});

describe("matchRule", () => {
  it("picks the most specific, newest rule", () => {
    const origin = "https://a.test" as DownloadRule["origin"];
    const wide = rule({ id: "w" as DownloadRule["id"], origin, client: "one" });
    const narrow = rule({
      id: "n" as DownloadRule["id"],
      origin,
      namePattern: "*.pdf",
      client: "two",
    });
    const newer = rule({
      id: "x" as DownloadRule["id"],
      origin,
      namePattern: "*.pdf",
      client: "three",
      createdAt: "2026-11-10T00:00:00.000Z" as DownloadRule["createdAt"],
    });
    expect(
      matchRule([wide, narrow, newer], { name: "a.PDF", mime: null, origin: "https://a.test" })
        ?.client,
    ).toBe("three");
    expect(
      matchRule([wide, narrow], { name: "a.csv", mime: null, origin: "https://a.test" })?.client,
    ).toBe("one");
    expect(matchRule([wide], { name: "a.csv", mime: null, origin: "https://b.test" })).toBeNull();
  });
});

describe("Move teaches a rule", () => {
  const file = {
    name: "invoice-1042.pdf",
    mime: "application/pdf",
    origin: "https://app.quickbooks.test",
  };
  const from = { client: null, project: null, kind: "Invoices" as const };

  it("a client change teaches an origin-wide rule that files the next download there", () => {
    const taught = ruleFromMove(
      { file, from, to: { client: "kincaid-electric", project: "Books", kind: null } },
      "r1" as DownloadRule["id"],
      "2026-11-17T00:00:00.000Z",
    );
    expect(taught).toMatchObject({
      origin: file.origin,
      namePattern: null,
      client: "kincaid-electric",
      project: "Books",
    });
    const next = decidePlacement(
      base({ name: "invoice-2000.pdf", rules: taught === null ? [] : [taught] }),
    );
    expect(next).toMatchObject({
      client: "kincaid-electric",
      project: "Books",
      kind: "Invoices",
      reason: "rule",
    });
  });

  it("a kind-only change teaches a per-extension rule", () => {
    const taught = ruleFromMove(
      { file, from, to: { client: null, project: null, kind: "Reports" } },
      "r2" as DownloadRule["id"],
      "2026-11-17T00:00:00.000Z",
    );
    expect(taught).toMatchObject({ namePattern: "*.pdf", kind: "Reports", client: null });
    expect(
      decidePlacement(base({ name: "x.pdf", rules: taught === null ? [] : [taught] })).kind,
    ).toBe("Reports");
    expect(
      decidePlacement(
        base({ name: "x.csv", mime: "text/csv", rules: taught === null ? [] : [taught] }),
      ).kind,
    ).toBe("Exports");
  });

  it("teaches nothing when nothing changed", () => {
    expect(
      ruleFromMove(
        { file, from, to: { client: null, project: null, kind: "Invoices" } },
        "r3" as DownloadRule["id"],
        "2026-11-17T00:00:00.000Z",
      ),
    ).toBeNull();
  });
});

describe("uniquePath and RulesStore", () => {
  it("adds a counter before the extension", async () => {
    const taken = new Set(["/a/x.pdf", "/a/x (2).pdf"]);
    expect(await uniquePath("/a/x.pdf", async (candidate) => taken.has(candidate))).toBe(
      "/a/x (3).pdf",
    );
    expect(await uniquePath("/a/y.pdf", async (candidate) => taken.has(candidate))).toBe(
      "/a/y.pdf",
    );
    expect(await uniquePath("/a/noext", async (candidate) => candidate === "/a/noext")).toBe(
      "/a/noext (2)",
    );
  });

  it("stores rules, replacing a rule with the same match", async () => {
    let file: string | null = null;
    const store = makeRulesStore({
      read: async () => file,
      write: async (text) => {
        file = text;
      },
    });
    const origin = "https://a.test" as DownloadRule["origin"];
    await store.add(rule({ id: "a" as DownloadRule["id"], origin, client: "one" }));
    await store.add(rule({ id: "b" as DownloadRule["id"], origin, client: "two" }));
    await store.add(
      rule({ id: "c" as DownloadRule["id"], origin, namePattern: "*.csv", client: "three" }),
    );
    expect((await store.list()).map((entry) => entry.id)).toEqual(["b", "c"]);
    await store.remove("b" as DownloadRule["id"]);
    expect((await store.list()).map((entry) => entry.id)).toEqual(["c"]);
  });
});
