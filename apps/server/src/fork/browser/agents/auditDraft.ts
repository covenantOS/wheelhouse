import { AgentAuditEntry } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const { id: _id, count: _count, firstAt: _firstAt, ...entryFields } = AgentAuditEntry.fields;

/** An audit row before the store numbers it; `key` makes every write and merge idempotent. */
export const AuditDraft = Schema.Struct({
  ...entryFields,
  key: Schema.String.check(Schema.isMaxLength(64), Schema.isPattern(/^[A-Za-z0-9_-]+$/)),
});
export type AuditDraft = typeof AuditDraft.Type;
