import { describe, expect, it } from "vite-plus/test";

import { withholdSensitiveError } from "./handlers.ts";

describe("browser tool errors", () => {
  it("withholds a page error whose text carries a card number or token", () => {
    for (const message of [
      "Error: 4242 4242 4242 4242",
      "Uncaught eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N",
      "password: hunter2hunter2",
    ]) {
      const out = withholdSensitiveError({ _tag: "PreviewAutomationExecutionError", message });
      expect(JSON.stringify(out)).not.toContain(message.split(" ").at(-1));
    }
  });

  it("passes an ordinary error through unchanged", () => {
    const error = { _tag: "PreviewAutomationTimeoutError", message: "Timed out after 15000ms." };
    expect(withholdSensitiveError(error)).toBe(error);
  });
});
