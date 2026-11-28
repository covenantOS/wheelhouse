/**
 * A file tool's risk follows what leaves the machine: a download writes only to Will's folders;
 * an upload to a site, or to a client's or shared Drive folder, discloses a file for good, which
 * is publishing and never covered by Allow everything.
 */
import type { AgentAction, RiskClass } from "@t3tools/contracts";

export type FileOperation =
  | { readonly _tag: "save" }
  | { readonly _tag: "upload" }
  | { readonly _tag: "toDrive"; readonly client: string | null; readonly folderId: string | null };

export const fileActionRisk = (
  operation: FileOperation,
): { readonly risk: RiskClass; readonly reversibility: AgentAction["reversibility"] } => {
  switch (operation._tag) {
    case "save":
      return { risk: "submit", reversibility: "compensable" };
    case "upload":
      return { risk: "publish", reversibility: "irreversible" };
    case "toDrive":
      return operation.client === null && operation.folderId === null
        ? { risk: "submit", reversibility: "compensable" }
        : { risk: "publish", reversibility: "irreversible" };
  }
};
