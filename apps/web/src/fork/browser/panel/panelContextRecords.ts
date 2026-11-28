import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { BrowserTabContextRecord, ScopedThreadRef } from "@t3tools/contracts";

const recordsByThread = new Map<string, ReadonlyArray<BrowserTabContextRecord>>();

export function setPanelContextRecords(
  threadRef: ScopedThreadRef,
  records: ReadonlyArray<BrowserTabContextRecord>,
): void {
  const key = scopedThreadKey(threadRef);
  if (records.length === 0) {
    recordsByThread.delete(key);
    return;
  }
  recordsByThread.set(key, records);
}

const NO_RECORDS: ReadonlyArray<BrowserTabContextRecord> = [];

export function readPanelContextRecords(
  threadRef: ScopedThreadRef,
): ReadonlyArray<BrowserTabContextRecord> {
  return recordsByThread.get(scopedThreadKey(threadRef)) ?? NO_RECORDS;
}
