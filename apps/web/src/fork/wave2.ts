import type { ForkShellContribution } from "./slots";
import { contribution as missionLane } from "./mission";
import { contribution as approvalsLane } from "./approvals";
import { contribution as historyLane } from "./history";
import { contribution as tidyLane } from "./tidy";
import { contribution as boostsLane } from "./boosts";
import { contribution as humanLane } from "./human";
import { contribution as runsLane } from "./runs";
import { contribution as filesLane } from "./files";
import { contribution as secretsLane } from "./secrets";
import { contribution as siteToolsLane } from "./siteTools";
import { contribution as nativeLane } from "./native";
import { contribution as personasLane } from "./personas";
import { contribution as onboardingLane } from "./onboarding";
import { contribution as adoptLane } from "./adopt";
import { contribution as keystoneLane } from "./keystone";

/**
 * Wheelhouse web lanes in merge order (`BrowserWindowRoot` reads `slots` from this list).
 * Keystone Cloud adds the sidebar header (`panelTop`), Teach Keystone (`toolbar`), and Policy
 * Firewall approval pill (`statusStrip`).
 */
export const WAVE2_CONTRIBUTIONS: ReadonlyArray<ForkShellContribution> = [
  keystoneLane,
  onboardingLane,
  adoptLane,
  missionLane,
  approvalsLane,
  historyLane,
  tidyLane,
  boostsLane,
  humanLane,
  runsLane,
  filesLane,
  secretsLane,
  siteToolsLane,
  nativeLane,
  personasLane,
];
