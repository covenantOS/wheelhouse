import * as NodeEvents from "node:events";

import { describe, expect, it, vi } from "vite-plus/test";

import { holdFirstNavigation } from "./GuestFirstDocument.ts";

const makeGuest = () => {
  const entries: Array<string> = [];
  const events = new NodeEvents.EventEmitter();
  const log: Array<string> = [];
  const commit = (url: string) => {
    entries.push(url);
    log.push(`commit ${url}`);
    events.emit("did-navigate");
  };
  const guest = Object.assign(events, {
    loadURL: vi.fn(async (url: string) => {
      commit(url);
    }),
    isDestroyed: () => false,
    session: { preconnect: vi.fn() },
    navigationHistory: {
      length: () => entries.length,
      getEntryAtIndex: (index: number) =>
        entries[index] === undefined ? null : { url: entries[index] },
      removeEntryAtIndex: (index: number) => {
        if (index === entries.length - 1) return false;
        entries.splice(index, 1);
        return true;
      },
    },
  });
  return { guest: guest as unknown as Electron.WebContents, entries, log };
};

describe("holdFirstNavigation", () => {
  it("registers on a committed blank page before the first real load commits", async () => {
    const { guest, entries, log } = makeGuest();
    const register = vi.fn(async () => {
      log.push("register");
    });
    holdFirstNavigation(guest, register);
    const first = guest.loadURL("https://forms.example/");
    expect(log).toEqual(["commit about:blank"]);
    await first;
    expect(log).toEqual(["commit about:blank", "register", "commit https://forms.example/"]);
    expect(entries).toEqual(["https://forms.example/"]);
  });

  it("opens the connection to the first page while the blank page commits", async () => {
    const { guest } = makeGuest();
    holdFirstNavigation(guest, async () => undefined);
    const load = guest.loadURL("https://forms.example/path");
    expect(guest.session.preconnect).toHaveBeenCalledWith({
      url: "https://forms.example/path",
      numSockets: 1,
    });
    await load;
  });

  it("passes later loads straight through", async () => {
    const { guest, log } = makeGuest();
    holdFirstNavigation(guest, async () => undefined);
    await guest.loadURL("https://a.example/");
    log.length = 0;
    await guest.loadURL("https://b.example/");
    expect(log).toEqual(["commit https://b.example/"]);
  });

  it("still loads the page when registration fails", async () => {
    const { guest, entries } = makeGuest();
    holdFirstNavigation(guest, async () => {
      throw new Error("debugger already attached");
    });
    await guest.loadURL("https://a.example/");
    expect(entries).toEqual(["https://a.example/"]);
  });

  it("reports ready after registration and a held load waits for it", async () => {
    const { guest, log } = makeGuest();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const held = holdFirstNavigation(guest, async () => {
      await gate;
      log.push("register");
    });
    const load = guest.loadURL("https://a.example/");
    await Promise.resolve();
    expect(log).not.toContain("commit https://a.example/");
    release();
    await load;
    await held.ready;
    expect(log).toEqual(["commit about:blank", "register", "commit https://a.example/"]);
  });
});
