import * as NodeEvents from "node:events";

import { assert, describe, it } from "@effect/vitest";

import { makeChannelFanout } from "./channelFanout.ts";

const STORE = "slp-browser:event:store-changed";
const AREA = "slp-browser:area-event";

describe("makeChannelFanout", () => {
  it("serves twenty subscribers per channel from one ipc listener and never warns", () => {
    const ipc = new NodeEvents.EventEmitter();
    const warnings: string[] = [];
    const onWarning = (warning: Error) => warnings.push(warning.name);
    process.on("warning", onWarning);
    const fanout = makeChannelFanout(ipc as never);
    const received: unknown[] = [];
    const offs = Array.from({ length: 20 }, (_, index) => [
      fanout.subscribe(STORE, (payload) => received.push([index, payload])),
      fanout.subscribe(AREA, () => undefined),
    ]).flat();
    assert.strictEqual(ipc.listenerCount(STORE), 1);
    assert.strictEqual(ipc.listenerCount(AREA), 1);
    ipc.emit(STORE, {}, "revision-2");
    assert.strictEqual(received.length, 20);
    for (const off of offs) off();
    for (const off of offs) off();
    assert.strictEqual(ipc.listenerCount(STORE), 0);
    assert.strictEqual(ipc.listenerCount(AREA), 0);
    assert.strictEqual(fanout.receiverCount(STORE), 0);
    process.off("warning", onWarning);
    assert.deepStrictEqual(warnings, []);
  });

  it("keeps delivering to the others when one subscriber leaves during a delivery", () => {
    const ipc = new NodeEvents.EventEmitter();
    const fanout = makeChannelFanout(ipc as never);
    const seen: string[] = [];
    const offFirst = fanout.subscribe(STORE, () => {
      seen.push("first");
      offFirst();
    });
    fanout.subscribe(STORE, () => seen.push("second"));
    ipc.emit(STORE, {}, null);
    ipc.emit(STORE, {}, null);
    assert.deepStrictEqual(seen, ["first", "second", "second"]);
    assert.strictEqual(fanout.receiverCount(STORE), 1);
  });

  it("subscribing the same function twice counts twice and each unsubscribe removes one", () => {
    const ipc = new NodeEvents.EventEmitter();
    const fanout = makeChannelFanout(ipc as never);
    let calls = 0;
    const receiver = () => {
      calls += 1;
    };
    const offA = fanout.subscribe(STORE, receiver);
    fanout.subscribe(STORE, receiver);
    ipc.emit(STORE, {}, null);
    assert.strictEqual(calls, 2);
    offA();
    ipc.emit(STORE, {}, null);
    assert.strictEqual(calls, 3);
  });
});
