/* oxlint-disable shadcn/no-unknown-classes -- Wheelhouse design classes are defined in personas.css and design.css. */
import "@fontsource-variable/inter";
import { createRef } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import "~/index.css";
import "../browser/shell/browserShell.css";
import "../design/prototypes/guestPages.css";
import "../design/prototypes/prototypes.css";
import "./personas.css";
import { BrowserShell } from "../browser/shell/BrowserShell";
import { createFakeSlpBrowserBridge } from "../browser/shell/fakeBridge";
import { AgentPanelView } from "../browser/panel/AgentPanelView";
import { RunChecklist, ThreadSample } from "../design/prototypes/AgentRunPanel";
import { designGuestRenderer } from "../design/prototypes/designGuestRenderer";
import { wheelhouseSnapshot } from "../design/prototypes/wheelhouseFixture";
import { FanoutBoard } from "./FanoutBoard";
import { fixtureFeed, FIXTURE_NOW } from "./fanoutFixture";
import { groupFanouts } from "./fanoutModel";
import { FanoutStripConnected } from "./FanoutStrip";
import { publishFanoutJobs, resetFanoutStore, setFanoutOpen } from "./fanoutStore";
import { PersonaPanelTop } from "./PersonaPicker";
import { setActivePersona } from "./personaStore";

type Theme = "light" | "dark";
type Size = readonly [number, number];

const OUT = "../../../../../.t3/screens/L22";
const WIDE: Size = [1440, 900];
const LAPTOP: Size = [1280, 800];
const label = (size: Size) => `${size[0]}x${size[1]}`;
const job = groupFanouts(fixtureFeed())[0]!;
void createRef;

function setTheme(theme: Theme) {
  document.documentElement.classList.toggle("dark", theme === "dark");
}

function finishAll() {
  for (const animation of document.getAnimations()) {
    const end = animation.effect?.getComputedTiming().endTime;
    if (typeof end === "number" && Number.isFinite(end)) animation.finish();
    else {
      animation.pause();
      animation.currentTime = 600;
    }
  }
}

async function mountShell(
  size: Size,
  options: { readonly strip: boolean; readonly stripOpen: boolean },
) {
  resetFanoutStore();
  if (options.strip) {
    publishFanoutJobs([job], FIXTURE_NOW);
    setFanoutOpen(options.stripOpen);
  }
  const snapshot = wheelhouseSnapshot({ size, panelOpen: true } as never);
  const fake = createFakeSlpBrowserBridge(snapshot);
  await page.viewport(size[0], size[1]);
  const windowId = snapshot.windows[0]!.id;
  const screen = await render(
    <BrowserShell
      windowId={windowId}
      bridge={fake.bridge}
      guestRenderer={designGuestRenderer}
      slots={{
        ...(options.strip ? { statusStrip: <FanoutStripConnected /> } : {}),
        agentPanel: (
          <AgentPanelView
            width={384}
            threadTitle="Audit the lead sheet"
            threads={[]}
            activeThreadId={null}
            environments={[]}
            environmentId={null}
            top={
              <>
                <PersonaPanelTop windowId={windowId} />
                <RunChecklist />
              </>
            }
            chat={<ThreadSample />}
            footer={null}
            creatingThread={false}
            onSelectThread={() => undefined}
            onNewThread={() => undefined}
            onOpenInT3Window={() => undefined}
            onSelectEnvironment={() => undefined}
            onResizeStart={() => undefined}
            onResizeStep={() => undefined}
          />
        ),
      }}
    />,
  );
  await vi.waitFor(() => expect(document.querySelector(".slp-browser-shell")).not.toBeNull());
  return screen;
}

it.each([
  ["light", WIDE],
  ["light", LAPTOP],
  ["dark", WIDE],
] as const)("persona picker open in the panel %s %j", async (theme, size) => {
  setTheme(theme);
  setActivePersona("seo-auditor");
  const screen = await mountShell(size, { strip: false, stripOpen: false });
  await userEvent.click(screen.getByRole("button", { name: /SEO auditor/ }));
  await expect.element(screen.getByRole("listbox", { name: "Personas" })).toBeVisible();
  finishAll();
  await page.screenshot({ path: `${OUT}/persona-picker-${theme}-${label(size)}.png` });
  await screen[Symbol.asyncDispose]();
  setActivePersona("default");
  setTheme("light");
});

it.each([
  ["light", WIDE],
  ["light", LAPTOP],
  ["dark", WIDE],
] as const)("fan-out board open from the strip %s %j", async (theme, size) => {
  setTheme(theme);
  const screen = await mountShell(size, { strip: true, stripOpen: true });
  await expect.element(screen.getByRole("progressbar")).toBeVisible();
  finishAll();
  await page.screenshot({ path: `${OUT}/fanout-board-${theme}-${label(size)}.png` });
  await screen[Symbol.asyncDispose]();
  setTheme("light");
});

it("the closed strip is one line and the board opens and closes from it", async () => {
  const screen = await mountShell(WIDE, { strip: true, stripOpen: false });
  const pill = screen.getByRole("button", { name: /Sheet 10 of 20/ });
  await expect.element(pill).toBeVisible();
  expect(document.querySelector(".wh-fanout")).toBeNull();
  await userEvent.click(pill);
  await expect.element(screen.getByRole("progressbar")).toBeVisible();
  expect(document.querySelectorAll(".wh-fanout-row")).toHaveLength(20);
  await userEvent.click(pill);
  await vi.waitFor(() => expect(document.querySelector(".wh-fanout")).toBeNull());
  finishAll();
  await page.screenshot({ path: `${OUT}/fanout-strip-light-1440x900.png` });
  await screen[Symbol.asyncDispose]();
});

it("the board alone at phone width keeps the label and the state", async () => {
  await page.viewport(390, 800);
  const screen = await render(
    <div className="wh" style={{ padding: 12 }}>
      <FanoutBoard job={job} nowMs={FIXTURE_NOW} />
    </div>,
    { router: false },
  );
  await expect.element(screen.getByRole("progressbar")).toBeVisible();
  finishAll();
  await page.screenshot({ path: `${OUT}/fanout-board-light-390x800.png` });
  await screen[Symbol.asyncDispose]();
});
