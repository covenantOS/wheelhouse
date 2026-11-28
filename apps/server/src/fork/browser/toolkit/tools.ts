import {
  BrowserActInput,
  BrowserActResult,
  BrowserCloseInput,
  BrowserDialogInput,
  BrowserEvaluateInput,
  BrowserHandoffInput,
  BrowserHandoffResult,
  BrowserNavigateInput,
  BrowserOpenInput,
  BrowserRecordingStartInput,
  BrowserRecordingStartResult,
  BrowserRecordingStopInput,
  BrowserRecordingStopResult,
  BrowserRequestTabInput,
  BrowserRequestTabResult,
  BrowserReturnTabInput,
  BrowserReturnTabResult,
  BrowserSnapshotInput,
  BrowserSnapshotResult,
  BrowserStatusInput,
  BrowserStatusResult,
  BrowserTabsInput,
  BrowserTabsResult,
  BrowserWaitForInput,
  OrchestratorMcpFailure,
  PreviewAutomationError,
  PreviewAutomationStatus,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ServerConfig from "../../../config.ts";
import * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import * as PreviewAutomationBroker from "../../../mcp/PreviewAutomationBroker.ts";
import { AgentControl } from "../agents/AgentControl.ts";
import { AgentIdentities } from "../agents/identities.ts";
import { BrowserToolFailure } from "../agents/errors.ts";
import { PageActionGate } from "./pageActions.ts";

const readDependencies = [
  McpInvocationContext.McpInvocationContext,
  PreviewAutomationBroker.PreviewAutomationBroker,
  AgentControl,
  AgentIdentities,
];
const dependencies = [...readDependencies, PageActionGate];

const BrowserFailure = Schema.Union([
  BrowserToolFailure,
  PreviewAutomationError,
  OrchestratorMcpFailure,
]);

/** Outside MCP clients only: threads on this environment drive tabs with `preview_*`. */
const onlyOutsideClients = (): boolean => {
  const fiber = Fiber.getCurrent();
  const scope =
    fiber && Context.getOrUndefined(fiber.context, McpInvocationContext.McpInvocationContext);
  return scope === undefined || (scope.thread === undefined && scope.client !== undefined);
};

const everyone = (): boolean => true;

const shared = <T extends Tool.Any>(tool: T): T =>
  tool.annotate(Tool.OpenWorld, true).annotate(McpSchema.EnabledWhen, everyone) as T;

const outside = <T extends Tool.Any>(tool: T, destructive: boolean): T =>
  tool
    .annotate(Tool.OpenWorld, true)
    .annotate(Tool.Destructive, destructive)
    .annotate(McpSchema.EnabledWhen, onlyOutsideClients) as T;

const TAB_HINT =
  "Pass the tabId browser_request_tab returned; with one lent tab and none of your own, it is the default.";

const BrowserTabsTool = shared(
  Tool.make("browser_tabs", {
    description:
      "List the user's browser spaces, profiles and tabs: itemId, space, kind, title, origin, awake, and who has it. Full URLs and tab ids appear only for tabs lent to you. `current` is the tab the user is looking at.",
    parameters: BrowserTabsInput,
    success: BrowserTabsResult,
    failure: BrowserFailure,
    dependencies,
  })
    .annotate(Tool.Title, "List browser tabs")
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true),
);

const BrowserRequestTabTool = shared(
  Tool.make("browser_request_tab", {
    description:
      "Borrow one of the user's tabs, by itemId from browser_tabs or 'current'. mode 'read' to snapshot and inspect, 'act' to click, type and navigate. The user sees a ring and a Stop button while you hold it. Returns the tabId to pass to the other tools; give it back with browser_return_tab when done.",
    parameters: BrowserRequestTabInput,
    success: BrowserRequestTabResult,
    failure: BrowserFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Borrow a browser tab")
    .annotate(Tool.Destructive, false),
);

const BrowserReturnTabTool = shared(
  Tool.make("browser_return_tab", {
    description: "Give a borrowed tab back to the user. The page stays as it is.",
    parameters: BrowserReturnTabInput,
    success: BrowserReturnTabResult,
    failure: BrowserFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Return a browser tab")
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true),
);

const BrowserHandoffTool = shared(
  Tool.make("browser_handoff", {
    description:
      "Ask the user to do something only a person can do on the page (sign in, 2FA, a captcha, a payment confirmation). Shows `message` on the tab and waits until they click Done, Cancel, or the timeout. Snapshot again afterwards; old refs are gone.",
    parameters: BrowserHandoffInput,
    success: BrowserHandoffResult,
    failure: BrowserFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Hand the page to the user")
    .annotate(Tool.Destructive, false),
);

const BrowserOpenTool = outside(
  Tool.make("browser_open", {
    description:
      "Open a background tab of your own in a space's profile, logged in as the user. `space` is a space id or name from browser_tabs. Returns its status with the tabId.",
    parameters: BrowserOpenInput,
    success: PreviewAutomationStatus,
    failure: BrowserFailure,
    dependencies,
  }).annotate(Tool.Title, "Open a browser tab"),
  false,
);

const BrowserStatusTool = outside(
  Tool.make("browser_status", {
    description: `Report a tab's URL, title, loading state, owner and pending dialog. ${TAB_HINT}`,
    parameters: BrowserStatusInput,
    success: BrowserStatusResult,
    failure: BrowserFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Get browser tab status")
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Idempotent, true),
  false,
);

export const BrowserSnapshotTool = outside(
  Tool.make("browser_snapshot", {
    description: `Read a tab: page text, interactive elements and an accessibility tree with refs. Target one with locator='aria-ref=<ref>'. Refs die on navigation, a new snapshot, or a handoff. includeImage=true adds a screenshot. ${TAB_HINT}`,
    parameters: BrowserSnapshotInput,
    success: BrowserSnapshotResult,
    failure: BrowserFailure,
    dependencies: readDependencies,
  })
    .annotate(Tool.Title, "Read a browser page")
    .annotate(Tool.Readonly, true),
  false,
);

const BrowserActTool = outside(
  Tool.make("browser_act", {
    description: `Act on a tab lent in 'act' mode or one you opened: click, type, press, hover, select, drag, scroll. Target with locator='aria-ref=<ref>' from browser_snapshot. A person's click or key takes over the tab and your call fails with human_control. Uploads only cancel a file picker (paths: []). type returns the field's resulting value; clear=true sets the field to text, so a retry never doubles it. A click or key that pays or sends a message waits for the user's approval. Pick a suggestion or autocomplete entry by clicking its option, not with Enter: Enter in a message or payment form counts as sending or paying. ${TAB_HINT}`,
    parameters: BrowserActInput,
    success: BrowserActResult,
    failure: BrowserFailure,
    dependencies,
  }).annotate(Tool.Title, "Act in a browser page"),
  true,
);

const BrowserEvaluateTool = outside(
  Tool.make("browser_evaluate", {
    description: `Read a page with JavaScript and return {value}, up to 64 KB. It runs under V8's side-effect check in the tab's main frame: anything that would change the page, send, schedule work, navigate or message another frame throws, and the call returns nothing. Never asks the user, never touches the page's own traffic, and works on a read lend. Take values with querySelector(All), textContent, innerText, value, getAttribute, dataset, getComputedStyle, getBoundingClientRect, closest and matches; same-origin frames are reachable through contentDocument, cookies and storage are closed. Not available: await, Promise, new URL, document.createElement, top-level var or function (use const and let), assigning to an outer variable inside a callback. To change the page use browser_act, or browser_script_write. ${TAB_HINT}`,
    parameters: BrowserEvaluateInput,
    success: Schema.Struct({ value: Schema.Unknown }),
    failure: BrowserFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Read a page with JavaScript")
    .annotate(Tool.Readonly, true),
  false,
);

const BrowserScriptWriteTool = shared(
  Tool.make("browser_script_write", {
    description: `Run JavaScript that changes a page, in the page's own context, and return {value}, up to 64 KB. Prefer browser_act or preview_act for clicks, typing and keys; use this only when no typed action can do the job. It goes through the user's approvals: under Allow everything it asks unless the site is on the user's scripts list (localhost and dev hosts); under YOLO it runs, except it still asks on checkouts and confirms on message apps. Needs an 'act' lend or your own tab. ${TAB_HINT}`,
    parameters: BrowserEvaluateInput,
    success: Schema.Struct({ value: Schema.Unknown }),
    failure: BrowserFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Run a page-changing script")
    .annotate(Tool.Destructive, true),
);

const BrowserWaitForTool = outside(
  Tool.make("browser_wait_for", {
    description: `Wait until the given locator, selector, text and URL conditions all match. ${TAB_HINT}`,
    parameters: BrowserWaitForInput,
    success: Schema.Struct({}),
    failure: BrowserFailure,
    dependencies,
  })
    .annotate(Tool.Title, "Wait for a page condition")
    .annotate(Tool.Readonly, true),
  false,
);

const BrowserNavigateTool = outside(
  Tool.make("browser_navigate", {
    description: `Navigate a tab lent in 'act' mode or one you opened. Pass url (http or https). ${TAB_HINT}`,
    parameters: BrowserNavigateInput,
    success: PreviewAutomationStatus,
    failure: BrowserFailure,
    dependencies,
  }).annotate(Tool.Title, "Navigate a browser tab"),
  false,
);

const BrowserDialogTool = outside(
  Tool.make("browser_dialog", {
    description: `Accept or dismiss the dialog browser_status reports. ${TAB_HINT}`,
    parameters: BrowserDialogInput,
    success: PreviewAutomationStatus,
    failure: BrowserFailure,
    dependencies,
  }).annotate(Tool.Title, "Resolve a browser dialog"),
  true,
);

const BrowserCloseTool = outside(
  Tool.make("browser_close", {
    description:
      "Close a tab you opened with browser_open. A borrowed tab is never closed; use browser_return_tab.",
    parameters: BrowserCloseInput,
    success: Schema.Struct({ closed: Schema.Boolean }),
    failure: BrowserFailure,
    dependencies,
  }).annotate(Tool.Title, "Close a browser tab"),
  true,
);

const BrowserRecordingStartTool = outside(
  Tool.make("browser_recording_start", {
    description: `Start recording a tab. ${TAB_HINT}`,
    parameters: BrowserRecordingStartInput,
    success: BrowserRecordingStartResult,
    failure: BrowserFailure,
    dependencies,
  }).annotate(Tool.Title, "Start a browser recording"),
  false,
);

const BrowserRecordingStopTool = outside(
  Tool.make("browser_recording_stop", {
    description:
      "Stop recording a tab. The video is attached to your mirror thread on the browser's machine; the result names it.",
    parameters: BrowserRecordingStopInput,
    success: BrowserRecordingStopResult,
    failure: BrowserFailure,
    dependencies: [...dependencies, FileSystem.FileSystem, ServerConfig.ServerConfig],
  }).annotate(Tool.Title, "Stop a browser recording"),
  false,
);

export const BrowserToolkitTools = Toolkit.make(
  BrowserTabsTool,
  BrowserRequestTabTool,
  BrowserReturnTabTool,
  BrowserHandoffTool,
  BrowserOpenTool,
  BrowserStatusTool,
  BrowserActTool,
  BrowserEvaluateTool,
  BrowserScriptWriteTool,
  BrowserWaitForTool,
  BrowserNavigateTool,
  BrowserDialogTool,
  BrowserCloseTool,
  BrowserRecordingStartTool,
  BrowserRecordingStopTool,
);

export const BrowserSnapshotToolkit = Toolkit.make(BrowserSnapshotTool);
