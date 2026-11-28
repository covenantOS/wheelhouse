import { describe, expect, it } from "vite-plus/test";

import type { ArcImportCounts, ArcInstallDetection } from "@t3tools/contracts";

import {
  allCountsMatch,
  canStart,
  countRows,
  initialWizardState,
  progressFraction,
  progressLabel,
  toImportOptions,
  warningCopy,
  wizardReducer,
} from "./importWizard.logic.ts";

const counts: ArcImportCounts = {
  profiles: 7,
  spaces: 7,
  favorites: 26,
  pinned: 26,
  folders: 11,
  todayTabs: 9,
  passwords: 826,
  cookies: 0,
  archived: 0,
  history: 0,
};

const detection = (overrides: Partial<ArcInstallDetection> = {}): ArcInstallDetection => ({
  found: true,
  dataPath:
    "C:\\Users\\demo\\AppData\\Local\\Packages\\TheBrowserCompany.Arc_x\\LocalCache\\Local\\Arc",
  counts,
  passwordsNeedCsv: false,
  ...overrides,
});

describe("wizardReducer", () => {
  it("moves from detection to options and turns passwords off when a CSV is needed", () => {
    const state = wizardReducer(initialWizardState(), {
      type: "detected",
      detection: detection({ passwordsNeedCsv: true }),
    });
    expect(state.step).toBe("options");
    expect(state.options.includePasswords).toBe(false);
  });

  it("runs, reports progress and finishes", () => {
    let state = wizardReducer(initialWizardState(), { type: "detected", detection: detection() });
    state = wizardReducer(state, { type: "started" });
    expect(state.step).toBe("running");
    state = wizardReducer(state, {
      type: "progress",
      progress: { stage: "creating-items", completed: 25, total: 100 },
    });
    expect(progressLabel(state.progress)).toBe("Creating tabs and favorites (25 of 100)");
    expect(progressFraction(state.progress)).toBe(0.25);
    state = wizardReducer(state, {
      type: "finished",
      result: { imported: counts, warnings: [] },
    });
    expect(state.step).toBe("done");
    expect(state.progress).toBeNull();
  });

  it("keeps the detection when restarting", () => {
    let state = wizardReducer(initialWizardState(), { type: "detected", detection: detection() });
    state = wizardReducer(state, { type: "failed", message: "boom" });
    expect(state.step).toBe("error");
    state = wizardReducer(state, { type: "restart" });
    expect(state.step).toBe("detect");
    expect(state.detection).not.toBeNull();
  });
});

describe("toImportOptions", () => {
  it("always requires an empty store and omits an unset CSV path", () => {
    expect(
      toImportOptions({
        includeTodayTabs: true,
        includeCookies: false,
        includePasswords: true,
        passwordsCsvPath: null,
      }),
    ).toEqual({
      includeTodayTabs: true,
      includeCookies: false,
      includePasswords: true,
      requireEmptyStore: true,
    });
  });

  it("passes the CSV path when one is picked", () => {
    expect(
      toImportOptions({
        includeTodayTabs: false,
        includeCookies: true,
        includePasswords: true,
        passwordsCsvPath: "C:\\Users\\demo\\passwords.csv",
      }).passwordsCsvPath,
    ).toBe("C:\\Users\\demo\\passwords.csv");
  });
});

describe("countRows", () => {
  it("compares every count with Arc's own", () => {
    const rows = countRows(counts, counts);
    expect(rows.map((row) => row.label)).toEqual([
      "Spaces",
      "Profiles",
      "Favorites",
      "Pinned",
      "Folders",
      "Today tabs",
      "Archived",
      "History",
      "Passwords",
      "Cookies",
    ]);
    expect(allCountsMatch(rows)).toBe(true);
  });

  it("flags a count that does not match", () => {
    const rows = countRows({ ...counts, pinned: 25 }, counts);
    expect(rows.find((row) => row.key === "pinned")).toEqual({
      key: "pinned",
      label: "Pinned",
      arc: 26,
      imported: 25,
      matches: false,
    });
    expect(allCountsMatch(rows)).toBe(false);
  });

  it("treats a missing Arc count as unknown rather than a mismatch", () => {
    const rows = countRows(counts, null);
    expect(rows.every((row) => row.arc === null && row.matches)).toBe(true);
  });

  it("shows archived and history when the result carries them", () => {
    const rows = countRows(
      { ...counts, archived: 1889, history: 200_000 } as ArcImportCounts,
      null,
    );
    expect(rows.find((row) => row.key === "archived")?.imported).toBe(1889);
    expect(rows.find((row) => row.key === "history")?.imported).toBe(200_000);
  });
});

describe("warningCopy", () => {
  it("writes one plain sentence per warning", () => {
    expect(
      warningCopy([
        { code: "profile-limit", count: 2 },
        { code: "password-decrypt-failed", count: 1 },
        { code: "unsupported-item", count: 1 },
      ]),
    ).toEqual([
      "2 Arc profiles could not be created; those spaces use the default profile.",
      "1 password could not be decrypted. Export them from Arc and import the file.",
      "1 live folder came over empty; Arc fills them from GitHub at runtime.",
    ]);
  });
});

describe("canStart", () => {
  it("needs a found install with counts", () => {
    const state = wizardReducer(initialWizardState(), { type: "detected", detection: detection() });
    expect(canStart(state)).toBe(true);
    expect(
      canStart(
        wizardReducer(initialWizardState(), {
          type: "detected",
          detection: detection({ found: false, counts: null }),
        }),
      ),
    ).toBe(false);
  });

  it("needs a CSV file when Arc's passwords are app-bound", () => {
    const state = wizardReducer(initialWizardState(), {
      type: "detected",
      detection: detection({ passwordsNeedCsv: true }),
    });
    expect(canStart(state)).toBe(false);
    const withCsv = wizardReducer(state, {
      type: "option-changed",
      options: { includePasswords: true, passwordsCsvPath: "C:\\passwords.csv" },
    });
    expect(canStart(withCsv)).toBe(true);
  });
});
