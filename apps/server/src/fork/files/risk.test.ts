import { expect, it } from "@effect/vitest";

import { fileActionRisk } from "./risk.ts";

it("classifies downloads as submit and anything that leaves the machine as publish", () => {
  expect(fileActionRisk({ _tag: "save" })).toEqual({
    risk: "submit",
    reversibility: "compensable",
  });
  expect(fileActionRisk({ _tag: "upload" }).risk).toBe("publish");
  expect(fileActionRisk({ _tag: "toDrive", client: null, folderId: null }).risk).toBe("submit");
  expect(fileActionRisk({ _tag: "toDrive", client: "kincaid-electric", folderId: null }).risk).toBe(
    "publish",
  );
  expect(fileActionRisk({ _tag: "toDrive", client: null, folderId: "folder-1" }).risk).toBe(
    "publish",
  );
});
