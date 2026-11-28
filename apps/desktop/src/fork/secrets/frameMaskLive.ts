/**
 * The CDP relay's two seams (`preview/DesktopBrowserHost.ts`): screenshots and screencast frames
 * of a page holding a filled secret leave the desktop untouched, or not at all. Broker-filled
 * fields are masked at the source by the guard stylesheet; the only frames withheld are the ones
 * taken while a fill is under way, inside a fill window, or while a marked field is revealed.
 */
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { SECRET_STATE } from "./pageScripts.ts";
import {
  FrameWithheld,
  revealExposes,
  revealOverlaps,
  screencastFrameTimeMs,
  type RevealWindow,
} from "./frameMask.ts";
import { SECRET_ISOLATED_WORLD, secretDocuments } from "./secretDocuments.ts";

const isFrameWithheld = Schema.is(FrameWithheld);

const nowMs = (): number => DateTime.toEpochMillis(DateTime.nowUnsafe());

export interface CapturableContents {
  readonly id: number;
  readonly executeJavaScriptInIsolatedWorld: Electron.WebContents["executeJavaScriptInIsolatedWorld"];
}

interface SecretState {
  readonly revealed: number;
  readonly reveals: ReadonlyArray<RevealWindow>;
}

const probeState = async (webContents: CapturableContents): Promise<SecretState> => {
  const state = (await webContents.executeJavaScriptInIsolatedWorld(SECRET_ISOLATED_WORLD, [
    { code: SECRET_STATE },
  ])) as { revealed?: unknown; reveals?: unknown };
  if (
    typeof state?.revealed !== "number" ||
    !Number.isSafeInteger(state.revealed) ||
    state.revealed < 0 ||
    !Array.isArray(state.reveals) ||
    state.reveals.some((window) => {
      if (typeof window !== "object" || window === null) return true;
      const candidate = window as RevealWindow;
      return (
        typeof candidate.start !== "number" ||
        !Number.isFinite(candidate.start) ||
        (candidate.end !== null &&
          (typeof candidate.end !== "number" ||
            !Number.isFinite(candidate.end) ||
            candidate.end < candidate.start))
      );
    })
  )
    throw new FrameWithheld({ message: "The page could not be checked." });
  return { revealed: state.revealed, reveals: state.reveals as ReadonlyArray<RevealWindow> };
};

const REVEALED_MESSAGE = "a filled secret is revealed on this page.";

/**
 * An image whose capture must be bracketed by reveal probes: taken only while every marked field
 * is masked, and withheld if any unmasked stretch overlapped the capture window.
 */
const screenshotInside = async (
  webContents: CapturableContents,
  capture: () => Promise<unknown>,
): Promise<unknown> => {
  const before = await probeState(webContents);
  if (before.revealed > 0) throw new FrameWithheld({ message: REVEALED_MESSAGE });
  const from = nowMs();
  const taken = await capture();
  const after = await probeState(webContents);
  if (after.revealed > 0 || revealOverlaps(after.reveals, from, nowMs()))
    throw new FrameWithheld({ message: REVEALED_MESSAGE });
  return taken;
};

/** Read before a capture starts; a fill that begins or settles during it withholds the image. */
export const captureStamp = (webContents: { readonly id: number }): number =>
  secretDocuments.stamp(webContents.id);

const fillGuarded = (
  webContents: CapturableContents,
  capture: () => Promise<unknown>,
): Promise<unknown> => {
  const stamp = captureStamp(webContents);
  return capture().then((taken) => {
    if (secretDocuments.pending(webContents.id) || secretDocuments.stamp(webContents.id) !== stamp)
      throw new FrameWithheld({ message: "a password or code is being filled into this page." });
    return taken;
  });
};

const asScreenshotError = (webContents: CapturableContents, cause: unknown): Error => {
  if (secretDocuments.pending(webContents.id))
    return new Error("Screenshot withheld: a password or code is being filled into this page.");
  return isFrameWithheld(cause)
    ? new Error(`Screenshot withheld: ${cause.message}`)
    : new Error("Screenshot withheld: the page holds a filled secret and could not be verified.");
};

/**
 * A `Page.captureScreenshot` flow for a secret-bearing page: the capture runs inside a window
 * bracketed by two reveal probes, so callers hand it the raw command rather than a taken result.
 * While any marked field is revealed the image is withheld; it is never masked after the fact.
 */
export const maskedScreenshot = async (
  webContents: CapturableContents,
  capture: () => Promise<unknown>,
): Promise<unknown> => {
  if (secretDocuments.pending(webContents.id))
    throw new Error("Screenshot withheld: a password or code is being filled into this page.");
  try {
    return secretDocuments.has(webContents.id)
      ? await screenshotInside(webContents, () => fillGuarded(webContents, capture))
      : await fillGuarded(webContents, capture);
  } catch (cause) {
    throw asScreenshotError(webContents, cause);
  }
};

/**
 * A `Page.captureScreenshot` result the relay already has, for a secret-bearing page. The taken
 * result is released only while the page holds no secret; once it does, the command is re-issued
 * inside the probed window and the unverifiable result is discarded.
 */
export const maskSecretScreenshot = async (
  webContents: Electron.WebContents,
  debuggee: Electron.Debugger,
  params: Record<string, unknown>,
  result: unknown,
  stamp: number,
): Promise<unknown> => {
  if (secretDocuments.pending(webContents.id) || secretDocuments.stamp(webContents.id) !== stamp)
    throw new Error("Screenshot withheld: a password or code is being filled into this page.");
  if (!secretDocuments.has(webContents.id)) return result;
  try {
    return await screenshotInside(webContents, () =>
      fillGuarded(webContents, () => debuggee.sendCommand("Page.captureScreenshot", params)),
    );
  } catch (cause) {
    throw asScreenshotError(webContents, cause);
  }
};

/** A frame withheld while a fill is under way or inside an exposure window, whenever it arrives. */
const frameWithheld = (webContentsId: number, frame: Record<string, unknown>): boolean =>
  secretDocuments.pending(webContentsId) ||
  secretDocuments.exposedAt(webContentsId, screencastFrameTimeMs(frame));

/**
 * A screencast frame after the gate: itself when the page holds no filled secret and no field is
 * or was revealed at the frame's moment, or null when it must be withheld.
 */
export const gateScreencastFrame = async (
  webContents: CapturableContents,
  frame: Record<string, unknown>,
): Promise<Record<string, unknown> | null> => {
  if (!secretDocuments.has(webContents.id)) return frame;
  if (frameWithheld(webContents.id, frame)) return null;
  try {
    const state = await probeState(webContents);
    if (state.revealed > 0) return null;
    if (revealExposes(state.reveals, screencastFrameTimeMs(frame))) return null;
    return frame;
  } catch {
    return null;
  }
};

/**
 * Handles a root-session `Page.screencastFrame` of a page that holds a filled secret: forwards
 * the frame untouched when every marked field was masked at the frame's moment, or acknowledges
 * and drops it. A frame stamped while a value was being filled or a field was revealed is
 * dropped, whenever it arrives. Returns false, untouched, for any other event or page.
 */
export const interceptSecretFrame = (
  webContents: Electron.WebContents,
  debuggee: Electron.Debugger,
  method: string,
  params: unknown,
  sessionId: string | undefined,
  forward: (frame: Record<string, unknown>) => void,
): boolean => {
  if (method !== "Page.screencastFrame" || (sessionId !== undefined && sessionId !== ""))
    return false;
  if (!secretDocuments.has(webContents.id)) return false;
  const frame = params as Record<string, unknown>;
  const drop = () => {
    void debuggee
      .sendCommand("Page.screencastFrameAck", { sessionId: frame["sessionId"] })
      .catch(() => undefined);
  };
  if (frameWithheld(webContents.id, frame)) {
    drop();
    return true;
  }
  void probeState(webContents)
    .then((state) => {
      if (state.revealed > 0 || revealExposes(state.reveals, screencastFrameTimeMs(frame)))
        throw new Error("revealed");
      return frame;
    })
    .then(forward, drop);
  return true;
};
