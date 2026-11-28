import type {
  ArcImportCounts,
  ArcImportOptions,
  ArcImportProgress,
  ArcImportResult,
  ArcImportWarning,
  ArcInstallDetection,
} from "@t3tools/contracts";

export type ImportWizardStep = "detect" | "options" | "running" | "done" | "error";

export interface ImportWizardOptions {
  readonly includeTodayTabs: boolean;
  readonly includeCookies: boolean;
  readonly includePasswords: boolean;
  readonly passwordsCsvPath: string | null;
}

export interface ImportWizardState {
  readonly step: ImportWizardStep;
  readonly detection: ArcInstallDetection | null;
  readonly options: ImportWizardOptions;
  readonly progress: ArcImportProgress | null;
  readonly result: ArcImportResult | null;
  readonly error: string | null;
}

export type ImportWizardAction =
  | { readonly type: "detected"; readonly detection: ArcInstallDetection }
  | { readonly type: "detect-failed"; readonly message: string }
  | { readonly type: "option-changed"; readonly options: Partial<ImportWizardOptions> }
  | { readonly type: "started" }
  | { readonly type: "progress"; readonly progress: ArcImportProgress }
  | { readonly type: "finished"; readonly result: ArcImportResult }
  | { readonly type: "failed"; readonly message: string }
  | { readonly type: "restart" };

export const initialWizardState = (): ImportWizardState => ({
  step: "detect",
  detection: null,
  options: {
    includeTodayTabs: true,
    includeCookies: true,
    includePasswords: true,
    passwordsCsvPath: null,
  },
  progress: null,
  result: null,
  error: null,
});

export const wizardReducer = (
  state: ImportWizardState,
  action: ImportWizardAction,
): ImportWizardState => {
  switch (action.type) {
    case "detected":
      return {
        ...state,
        step: "options",
        detection: action.detection,
        options: {
          ...state.options,
          includePasswords: !action.detection.passwordsNeedCsv,
        },
        error: null,
      };
    case "detect-failed":
      return { ...state, step: "error", error: action.message };
    case "option-changed":
      return { ...state, options: { ...state.options, ...action.options } };
    case "started":
      return { ...state, step: "running", progress: null, result: null, error: null };
    case "progress":
      return { ...state, progress: action.progress };
    case "finished":
      return { ...state, step: "done", result: action.result, progress: null };
    case "failed":
      return { ...state, step: "error", error: action.message, progress: null };
    case "restart":
      return { ...initialWizardState(), detection: state.detection };
  }
};

export const toImportOptions = (options: ImportWizardOptions): ArcImportOptions => ({
  includeTodayTabs: options.includeTodayTabs,
  includeCookies: options.includeCookies,
  includePasswords: options.includePasswords,
  ...(options.passwordsCsvPath === null ? {} : { passwordsCsvPath: options.passwordsCsvPath }),
  requireEmptyStore: true,
});

export interface CountRow {
  readonly key: string;
  readonly label: string;
  readonly arc: number | null;
  readonly imported: number;
  readonly matches: boolean;
}

const countValue = (counts: ArcImportCounts, key: string): number => {
  const record = counts as unknown as Record<string, number | undefined>;
  return record[key] ?? 0;
};

const ROWS: ReadonlyArray<{ readonly key: string; readonly label: string }> = [
  { key: "spaces", label: "Spaces" },
  { key: "profiles", label: "Profiles" },
  { key: "favorites", label: "Favorites" },
  { key: "pinned", label: "Pinned" },
  { key: "folders", label: "Folders" },
  { key: "todayTabs", label: "Today tabs" },
  { key: "archived", label: "Archived" },
  { key: "history", label: "History" },
  { key: "passwords", label: "Passwords" },
  { key: "cookies", label: "Cookies" },
];

/** The end-of-import table: what Arc holds beside what the store accepted. */
export const countRows = (
  imported: ArcImportCounts,
  arcCounts: ArcImportCounts | null,
): ReadonlyArray<CountRow> =>
  ROWS.map((row) => {
    const value = countValue(imported, row.key);
    const arc = arcCounts === null ? null : countValue(arcCounts, row.key);
    return {
      key: row.key,
      label: row.label,
      arc,
      imported: value,
      matches: arc === null ? true : arc === value,
    };
  });

export const allCountsMatch = (rows: ReadonlyArray<CountRow>): boolean =>
  rows.every((row) => row.matches);

const STAGE_LABELS: Readonly<Record<ArcImportProgress["stage"], string>> = {
  "reading-sidebar": "Reading Arc's sidebar",
  "creating-profiles": "Creating profiles",
  "creating-spaces": "Creating spaces",
  "creating-items": "Creating tabs and favorites",
  "importing-cookies": "Copying cookies",
  "importing-passwords": "Copying passwords",
  done: "Finishing",
};

export const progressLabel = (progress: ArcImportProgress | null): string => {
  if (progress === null) return "Starting";
  const label = STAGE_LABELS[progress.stage];
  return progress.total > 1 ? `${label} (${progress.completed} of ${progress.total})` : label;
};

export const progressFraction = (progress: ArcImportProgress | null): number => {
  if (progress === null || progress.total === 0) return 0;
  return Math.min(1, progress.completed / progress.total);
};

const WARNING_COPY: Readonly<Record<ArcImportWarning["code"], (count: number) => string>> = {
  "profile-limit": (count) =>
    `${count} Arc ${count === 1 ? "profile" : "profiles"} could not be created; those spaces use the default profile.`,
  "unsupported-item": (count) =>
    `${count} live ${count === 1 ? "folder" : "folders"} came over empty; Arc fills them from GitHub at runtime.`,
  "password-decrypt-failed": (count) =>
    `${count} ${count === 1 ? "password" : "passwords"} could not be decrypted. Export them from Arc and import the file.`,
  "cookie-import-failed": (count) =>
    `${count} ${count === 1 ? "cookie" : "cookies"} could not be copied, so some sites may ask you to sign in again.`,
  "duplicate-skipped": (count) =>
    `${count} duplicate ${count === 1 ? "entry was" : "entries were"} skipped.`,
};

export const warningCopy = (warnings: ReadonlyArray<ArcImportWarning>): ReadonlyArray<string> =>
  warnings.map((warning) => WARNING_COPY[warning.code](warning.count));

export const canStart = (state: ImportWizardState): boolean =>
  state.step === "options" &&
  state.detection?.found === true &&
  state.detection.counts !== null &&
  (!state.options.includePasswords || state.detection.passwordsNeedCsv
    ? state.options.passwordsCsvPath !== null
    : true);
