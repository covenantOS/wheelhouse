import { BrowserToolErrorCode } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export class BrowserToolFailure extends Schema.TaggedError<BrowserToolFailure>()(
  "BrowserToolFailure",
  {
    code: Schema.Union([
      BrowserToolErrorCode,
      Schema.Literals(["human_control", "lease_moved", "read_only_lease", "invalid_request"]),
    ]),
    message: Schema.String,
  },
) {}

export const browserToolFailure = (code: BrowserToolFailure["code"], message: string) =>
  new BrowserToolFailure({ code, message });

export const stoppedByUser = () =>
  browserToolFailure(
    "stopped_by_user",
    "The user stopped this agent in the browser. Every browser call fails until the user lets it work again.",
  );

export const pausedAfterRestart = () =>
  browserToolFailure(
    "stopped_by_user",
    "The browser restarted unexpectedly, so this agent's access is paused. Every browser call fails until the user resumes it from the browser's Agents settings.",
  );
