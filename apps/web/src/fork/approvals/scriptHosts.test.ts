import { describe, expect, it } from "vite-plus/test";

import { parseScriptHosts } from "./model";

describe("parseScriptHosts", () => {
  it("splits on lines, commas and spaces, lowercases and drops repeats", () => {
    expect(parseScriptHosts("localhost\n*.Dev.Example.com, 127.0.0.1  localhost\n\n")).toEqual({
      hosts: ["localhost", "*.dev.example.com", "127.0.0.1"],
      invalid: [],
    });
  });

  it("reports entries that are not hosts instead of saving them", () => {
    expect(parseScriptHosts("https://example.com\nok.test\nbad/host")).toEqual({
      hosts: ["ok.test"],
      invalid: ["https://example.com", "bad/host"],
    });
  });

  it("keeps IPv6 literals and caps the list at 200 hosts", () => {
    expect(parseScriptHosts("[::1]").hosts).toEqual(["[::1]"]);
    const many = Array.from({ length: 205 }, (_, index) => `h${index}.test`).join("\n");
    const draft = parseScriptHosts(many);
    expect(draft.hosts).toHaveLength(200);
    expect(draft.invalid).toHaveLength(5);
  });
});
