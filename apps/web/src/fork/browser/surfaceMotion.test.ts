import { beforeEach, describe, expect, it } from "vite-plus/test";

import { acquireBrowserSurface, useBrowserSurfaceStore } from "~/browser/browserSurfaceStore";
import { resolveHostedBrowserWebviewWrapperStyle } from "~/browser/hostedBrowserWebviewStyle";

const rect = { x: 240, y: 48, width: 900, height: 640 };
const hiddenSize = { width: 900, height: 640 };
const peekMotion = {
  transform: "translateY(14px) scale(0.955)",
  transformOrigin: "50% 0%",
  opacity: 0,
  clipPath: "inset(0 round 14px)",
};

describe("surface lease motion", () => {
  beforeEach(() => {
    useBrowserSurfaceStore.setState({ activityByTabId: {}, byTabId: {} });
  });

  it("leaves a lease without motion exactly as before", () => {
    const lease = acquireBrowserSurface("tab-a");
    lease.present(rect, true, 10);
    expect(useBrowserSurfaceStore.getState().byTabId["tab-a"]).not.toHaveProperty("motion");
    expect(
      resolveHostedBrowserWebviewWrapperStyle({
        active: true,
        renderingActive: true,
        rect,
        hiddenSize,
        cornerRadius: 10,
      }),
    ).toEqual({
      left: 240,
      top: 48,
      width: 900,
      height: 640,
      zIndex: 30,
      pointerEvents: "auto",
      borderRadius: 10,
    });
    lease.release();
  });

  it("carries motion on the lease, clears it when the next present omits it, and skips no-op updates", () => {
    const lease = acquireBrowserSurface("tab-b");
    lease.present(rect, true, 14, 30, peekMotion);
    const first = useBrowserSurfaceStore.getState().byTabId["tab-b"];
    expect(first?.motion).toEqual(peekMotion);
    lease.present(rect, true, 14, 30, { ...peekMotion });
    expect(useBrowserSurfaceStore.getState().byTabId["tab-b"]).toBe(first);
    lease.present(rect, true, 14, 30);
    expect(useBrowserSurfaceStore.getState().byTabId["tab-b"]).not.toHaveProperty("motion");
    lease.release();
  });

  it("applies motion to the guest wrapper only while the guest is shown", () => {
    expect(
      resolveHostedBrowserWebviewWrapperStyle({
        active: true,
        renderingActive: true,
        rect,
        hiddenSize,
        motion: peekMotion,
      }),
    ).toMatchObject(peekMotion);
    const hidden = resolveHostedBrowserWebviewWrapperStyle({
      active: false,
      renderingActive: false,
      rect,
      hiddenSize,
      motion: peekMotion,
    });
    expect(hidden).not.toHaveProperty("transform");
    expect(hidden).not.toHaveProperty("opacity");
  });
});
