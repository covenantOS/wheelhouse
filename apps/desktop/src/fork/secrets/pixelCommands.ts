/**
 * Which CDP commands return pixels of a page and which event carries them. The CDP tap layer
 * refuses the commands and withholds the event from taps; only the pixel gate handles them.
 */
const PIXEL_COMMANDS: ReadonlySet<string> = new Set([
  "Page.captureScreenshot",
  "Page.startScreencast",
  "Page.printToPDF",
  "HeadlessExperimental.beginFrame",
]);

const PIXEL_EVENTS: ReadonlySet<string> = new Set(["Page.screencastFrame"]);

export const isPixelCdpMethod = (method: string): boolean => PIXEL_COMMANDS.has(method);

export const isPixelCdpEvent = (method: string): boolean => PIXEL_EVENTS.has(method);
