import "@fontsource-variable/inter";
import {
  DEFAULT_APPROVAL_SETTINGS,
  DEFAULT_BROWSER_SETTINGS,
  type BrowserSettings,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../../test/render";
import "~/index.css";
import "../shell/browserShell.css";
import "../../design/skin.css";
import { resetApprovalsStore } from "../../approvals/client";
import { installAreaClient } from "../../history/areaClient";
import { createFakeSlpBrowserBridge } from "../shell/fakeBridge";
import { wheelhouseSnapshot } from "../../design/prototypes/wheelhouseFixture";
import { SlpBrowserSettingsSections } from "./SlpBrowserSettingsSections";

const OUT = "../../../../../../.t3/screens/ux-reset";

it("lets Settings > Browser choose the search engine, Google by default", async () => {
  using _cleanup = {
    [Symbol.dispose]: () => {
      resetApprovalsStore();
      installAreaClient(null);
      vi.unstubAllGlobals();
    },
  };
  resetApprovalsStore();
  installAreaClient({
    available: true,
    invoke: async <A,>(area: string, method: string) => {
      if (area === "approvals" && method === "list") {
        return { grants: [], pending: [], settings: DEFAULT_APPROVAL_SETTINGS } as A;
      }
      if (area === "secrets" && method === "listOtpSettings") return [] as A;
      return undefined as A;
    },
    on: () => () => undefined,
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(new ReadableStream<Uint8Array>(), {
          headers: { "content-type": "application/x-ndjson" },
        }),
    ),
  );
  const fake = createFakeSlpBrowserBridge(wheelhouseSnapshot({}));
  let stored: BrowserSettings = DEFAULT_BROWSER_SETTINGS;
  const bridge = {
    ...fake.bridge,
    getSettings: async () => stored,
    setSettings: async (next: BrowserSettings) => {
      stored = next;
      return next;
    },
  };
  vi.stubGlobal("desktopBridge", { ...window.desktopBridge, slpBrowser: bridge });

  await page.viewport(900, 640);
  await using _screen = await render(<SlpBrowserSettingsSections />);

  const select = page.getByRole("combobox", { name: "Search engine" });
  await expect.element(select).toHaveValue("google");
  expect(
    [...select.element().querySelectorAll("option")].map((option) => option.textContent),
  ).toEqual(["Google", "Bing", "DuckDuckGo", "Kagi"]);
  await page.screenshot({ path: `${OUT}/settings-search-engine-900x640.png` });

  await userEvent.selectOptions(select, "duckduckgo");
  await vi.waitFor(() => expect(stored.defaultSearchEngine).toBe("duckduckgo"));

  await userEvent.click(page.getByRole("switch", { name: "Search suggestions" }));
  await vi.waitFor(() => expect(stored.searchSuggestions).toBe(false));
  expect(stored.defaultSearchEngine).toBe("duckduckgo");
});
