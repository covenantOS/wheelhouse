import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { PERSONA_SECTION_MARKER } from "../../personas/personaCatalog";
import { armActivePersonaForThread, composePanelMessage } from "./panelPersona";

const thread = (id: string) => scopeThreadRef("env-1" as EnvironmentId, id as ThreadId);
const prelude = async (persona: string) => ({
  persona,
  hash: "hash-1",
  text: `# ${persona} prelude\n`,
});

describe("panel threads under a persona", () => {
  it("opens the first message with the persona prelude and leaves later messages plain", async () => {
    const ref = thread("thread-seo");
    expect(await armActivePersonaForThread(ref, "seo-auditor", prelude)).toBe(true);
    const first = composePanelMessage(ref, "  Audit this page  ");
    expect(first).toBe(`# seo-auditor prelude\n${PERSONA_SECTION_MARKER}Audit this page\n`);
    expect(composePanelMessage(ref, "And the next one")).toBe("And the next one");
  });

  it("keeps the default persona and an unavailable prelude plain", async () => {
    const plain = thread("thread-default");
    expect(await armActivePersonaForThread(plain, "default", prelude)).toBe(false);
    expect(composePanelMessage(plain, "Hello")).toBe("Hello");
    const missing = thread("thread-missing");
    expect(await armActivePersonaForThread(missing, "writer", async () => null)).toBe(false);
    expect(composePanelMessage(missing, "Hello")).toBe("Hello");
  });

  it("keeps each thread's prelude to that thread", async () => {
    await armActivePersonaForThread(thread("thread-a"), "seo-auditor", prelude);
    expect(composePanelMessage(thread("thread-b"), "Hi")).toBe("Hi");
    expect(composePanelMessage(thread("thread-a"), "Hi")).toContain("seo-auditor prelude");
  });
});
