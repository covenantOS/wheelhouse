import { expect, it } from "vite-plus/test";

import { FilesToolkit } from "../files/tools.ts";
import { FormsToolkit } from "../forms/tools.ts";
import { PrefsToolkit } from "../prefs/tools.ts";
import { advertisedJsonSchema } from "../../mcp/advertisedJsonSchema.ts";
import { SecretsToolkit } from "./tools.ts";

const toolkits = [SecretsToolkit, FormsToolkit, PrefsToolkit, FilesToolkit];

it("advertises a JSON schema for every lane tool", () => {
  const names: string[] = [];
  for (const toolkit of toolkits) {
    for (const [name, tool] of Object.entries(toolkit.tools)) {
      names.push(name);
      const schema = advertisedJsonSchema(tool as never) as { type?: string };
      expect(schema.type, name).toBe("object");
    }
  }
  expect(names.toSorted()).toEqual(
    [
      "fill_credential",
      "files_list",
      "files_read",
      "files_save",
      "files_to_drive",
      "files_upload",
      "form_fill",
      "prefs_read",
      "read",
      "secret_fill",
      "secret_refs",
    ].toSorted(),
  );
  expect(new Set(names).size).toBe(names.length);
});
