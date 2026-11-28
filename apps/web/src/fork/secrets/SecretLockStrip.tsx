/* oxlint-disable shadcn/no-unknown-classes -- Carbon Copy classes are defined in secrets.css. */
import { LockIcon } from "lucide-react";

import { useSecretLocks } from "./client";
import { LOCK_DETAIL, lockHeadline } from "./lockModel";

import "../design/tokens.css";
import "../design/design.css";
import "./secrets.css";

/** Shown only when the desktop probe keeps failing; Will's click is the only way out. */
export function SecretLockStrip() {
  const { locks, unlock } = useSecretLocks();
  if (locks.length === 0) return null;
  return (
    <div className="whs2-lock" role="status">
      <LockIcon aria-hidden className="whs2-lock-icon" size={14} />
      <div className="whs2-lock-text">
        <p className="whs2-lock-head">{lockHeadline(locks.length)}</p>
        <p className="whs2-lock-detail">{LOCK_DETAIL}</p>
      </div>
      <div className="whs2-lock-actions">
        {locks.map((lock) => (
          <button
            key={lock.tabId}
            type="button"
            className="whs2-lock-button"
            onClick={() => void unlock(lock.tabId)}
          >
            {locks.length === 1 ? "Unlock" : `Unlock ${lock.tabId.slice(-6)}`}
          </button>
        ))}
      </div>
    </div>
  );
}
