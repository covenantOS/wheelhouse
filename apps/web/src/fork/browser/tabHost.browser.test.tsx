import type { ScopedThreadRef } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  environmentId: null as ScopedThreadRef["environmentId"] | null,
  threadRefs: [] as ScopedThreadRef[],
}));

vi.mock("~/state/environments", () => ({
  usePrimaryEnvironmentId: () => state.environmentId,
}));
vi.mock("~/browser/HostedBrowserWebview", () => ({
  HostedBrowserWebview: (props: { readonly threadRef: ScopedThreadRef }) => {
    state.threadRefs.push(props.threadRef);
    return <div data-testid="shell-guest" />;
  },
}));

import { TabHost, type BrowserGuestDescriptor } from "./tabHost";

const guest: BrowserGuestDescriptor = {
  itemId: "item-one" as BrowserGuestDescriptor["itemId"],
  tabId: "tab-one" as BrowserGuestDescriptor["tabId"],
  initialUrl: "https://example.com/",
  profileId: "default",
};

it("waits for the local environment and uses it for every shell guest", async () => {
  state.threadRefs = [];
  state.environmentId = null;
  const ui = () => (
    <TabHost windowId="bw-one" guests={[guest]}>
      <div />
    </TabHost>
  );
  await using screen = await render(ui(), { router: false });
  expect(state.threadRefs).toEqual([]);

  state.environmentId = "env-local" as ScopedThreadRef["environmentId"];
  await screen.rerender(ui());
  expect(state.threadRefs.map((ref) => ref.environmentId)).toEqual(["env-local"]);
  expect(state.threadRefs.map((ref) => ref.threadId)).toEqual(["slp-browser-shell"]);
});
