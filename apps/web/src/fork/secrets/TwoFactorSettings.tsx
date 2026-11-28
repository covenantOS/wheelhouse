/* oxlint-disable shadcn/no-unknown-classes -- Carbon Copy classes are defined in secrets.css. */
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  KeyRoundIcon,
  MailIcon,
  MessageSquareIcon,
  PlusIcon,
  UserRoundIcon,
  XIcon,
} from "lucide-react";
import { useId, useRef, useState } from "react";

import type { OtpSiteSettings, OtpSource } from "@t3tools/contracts";
import { OTP_SOURCES } from "@t3tools/contracts";

import { useOtpSettings } from "./client";
import {
  SOURCE_LABEL,
  SOURCE_NOTE,
  hostOf,
  moveSource,
  newSettings,
  normalizeSiteInput,
  orderSummary,
  parseInbox,
  smsDraftOf,
  smsRouteOf,
  toggleSource,
  type SmsDraft,
} from "./model";

import "../design/tokens.css";
import "../design/design.css";
import "./secrets.css";

const SOURCE_ICON: Record<OtpSource, typeof KeyRoundIcon> = {
  totp: KeyRoundIcon,
  email: MailIcon,
  sms: MessageSquareIcon,
  human: UserRoundIcon,
};

function EmailFields({
  settings,
  onChange,
}: {
  readonly settings: OtpSiteSettings;
  readonly onChange: (next: OtpSiteSettings) => void;
}) {
  const senderId = useId();
  const inboxId = useId();
  const [inboxInvalid, setInboxInvalid] = useState(false);
  return (
    <>
      <label className="whs2-field" htmlFor={inboxId}>
        <span>Codes arrive in the inbox</span>
        <input
          id={inboxId}
          defaultValue={settings.emailInbox ?? ""}
          placeholder="codes@example.com"
          spellCheck={false}
          autoComplete="off"
          aria-invalid={inboxInvalid}
          onBlur={(event) => {
            const parsed = parseInbox(event.target.value);
            setInboxInvalid(!parsed.ok);
            if (parsed.ok) onChange({ ...settings, emailInbox: parsed.value });
          }}
        />
        {inboxInvalid ? <span className="whs2-error">Use a full email address.</span> : null}
      </label>
      <label className="whs2-field" htmlFor={senderId}>
        <span>Code emails come from</span>
        <input
          id={senderId}
          defaultValue={settings.emailSenderDomain ?? ""}
          placeholder="acme.test"
          spellCheck={false}
          autoComplete="off"
          onBlur={(event) =>
            onChange({
              ...settings,
              emailSenderDomain: event.target.value.trim().replace(/^@/, "") || null,
            })
          }
        />
      </label>
    </>
  );
}

function SmsFields({
  settings,
  onChange,
}: {
  readonly settings: OtpSiteSettings;
  readonly onChange: (next: OtpSiteSettings) => void;
}) {
  const ids = [useId(), useId(), useId(), useId(), useId()] as const;
  const [draft, setDraft] = useState<SmsDraft>(() => smsDraftOf(settings.sms));
  const [incomplete, setIncomplete] = useState(false);
  const latest = useRef(draft);
  const commit = (next: SmsDraft) => {
    latest.current = next;
    setDraft(next);
  };
  const save = () => {
    const route = smsRouteOf(latest.current);
    const empty = latest.current.senders.trim() === "" && settings.sms === null;
    setIncomplete(route === null && !empty);
    if (route !== null || latest.current.senders.trim() === "")
      onChange({ ...settings, sms: route });
  };
  return (
    <>
      <label className="whs2-field" htmlFor={ids[0]}>
        <span>Texts arrive through</span>
        <select
          id={ids[0]}
          value={draft.provider}
          onChange={(event) => {
            commit({ ...draft, provider: event.target.value === "twilio" ? "twilio" : "quo" });
          }}
          onBlur={save}
        >
          <option value="quo">Quo</option>
          <option value="twilio">Twilio</option>
        </select>
      </label>
      {draft.provider === "quo" ? (
        <label className="whs2-field" htmlFor={ids[1]}>
          <span>Quo phone number id</span>
          <input
            id={ids[1]}
            value={draft.phoneNumberId}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => commit({ ...draft, phoneNumberId: event.target.value })}
            onBlur={save}
          />
        </label>
      ) : (
        <>
          <label className="whs2-field" htmlFor={ids[2]}>
            <span>Twilio client</span>
            <input
              id={ids[2]}
              value={draft.clientSlug}
              placeholder="kincaid-electric"
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => commit({ ...draft, clientSlug: event.target.value })}
              onBlur={save}
            />
          </label>
          <label className="whs2-field" htmlFor={ids[3]}>
            <span>Number that receives the texts</span>
            <input
              id={ids[3]}
              value={draft.toNumber}
              placeholder="+18135550100"
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => commit({ ...draft, toNumber: event.target.value })}
              onBlur={save}
            />
          </label>
        </>
      )}
      <label className="whs2-field" htmlFor={ids[4]}>
        <span>Texts come from</span>
        <input
          id={ids[4]}
          value={draft.senders}
          placeholder="+18135550123, 22395"
          spellCheck={false}
          autoComplete="off"
          aria-invalid={incomplete}
          onChange={(event) => commit({ ...draft, senders: event.target.value })}
          onBlur={save}
        />
        {incomplete ? (
          <span className="whs2-error">
            Fill every field, with numbers or short codes for senders.
          </span>
        ) : null}
      </label>
    </>
  );
}

function SiteRow({
  settings,
  open,
  onToggleOpen,
  onChange,
}: {
  readonly settings: OtpSiteSettings;
  readonly open: boolean;
  readonly onToggleOpen: () => void;
  readonly onChange: (next: OtpSiteSettings) => void;
}) {
  const panelId = useId();
  const patternId = useId();
  return (
    <li className="whs2-site" data-enabled={settings.enabled}>
      <div className="whs2-row">
        <button
          type="button"
          role="switch"
          aria-checked={settings.enabled}
          aria-label={`Relay codes for ${hostOf(settings.origin)}`}
          className="whs2-switch"
          onClick={() => onChange({ ...settings, enabled: !settings.enabled })}
        />
        <button
          type="button"
          className="whs2-summary"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={onToggleOpen}
        >
          <span className="whs2-host">{hostOf(settings.origin)}</span>
          <span className="whs2-order">
            {settings.enabled ? orderSummary(settings) : "Off. Agents ask you instead."}
          </span>
          <ChevronRightIcon size={14} strokeWidth={1.75} className="whs2-chevron" aria-hidden />
        </button>
      </div>
      {open ? (
        <div className="whs2-detail" id={panelId}>
          <ol className="whs2-sources">
            {settings.order.map((source, index) => {
              const Icon = SOURCE_ICON[source];
              return (
                <li key={source} className="whs2-source">
                  <span className="whs2-rank">{index + 1}</span>
                  <Icon size={14} strokeWidth={1.75} aria-hidden />
                  <span className="whs2-source-text">
                    <span className="whs2-source-name">{SOURCE_LABEL[source]}</span>
                    <span className="whs2-source-note">{SOURCE_NOTE[source]}</span>
                  </span>
                  <button
                    type="button"
                    className="whs2-icon"
                    aria-label={`Move ${SOURCE_LABEL[source]} earlier`}
                    disabled={index === 0}
                    onClick={() =>
                      onChange({ ...settings, order: moveSource(settings.order, source, -1) })
                    }
                  >
                    <ArrowUpIcon size={13} strokeWidth={1.75} />
                  </button>
                  <button
                    type="button"
                    className="whs2-icon"
                    aria-label={`Move ${SOURCE_LABEL[source]} later`}
                    disabled={index === settings.order.length - 1}
                    onClick={() =>
                      onChange({ ...settings, order: moveSource(settings.order, source, 1) })
                    }
                  >
                    <ArrowDownIcon size={13} strokeWidth={1.75} />
                  </button>
                  <button
                    type="button"
                    className="whs2-icon"
                    aria-label={`Stop using ${SOURCE_LABEL[source]}`}
                    disabled={settings.order.length === 1}
                    onClick={() =>
                      onChange({ ...settings, order: toggleSource(settings.order, source) })
                    }
                  >
                    <XIcon size={13} strokeWidth={1.75} />
                  </button>
                </li>
              );
            })}
          </ol>
          <div className="whs2-add">
            {OTP_SOURCES.filter((source) => !settings.order.includes(source)).map((source) => (
              <button
                key={source}
                type="button"
                className="whs2-chip"
                onClick={() =>
                  onChange({ ...settings, order: toggleSource(settings.order, source) })
                }
              >
                <PlusIcon size={12} strokeWidth={1.75} aria-hidden />
                {SOURCE_LABEL[source]}
              </button>
            ))}
          </div>
          {settings.order.includes("email") ? (
            <EmailFields settings={settings} onChange={onChange} />
          ) : null}
          {settings.order.includes("sms") ? (
            <SmsFields settings={settings} onChange={onChange} />
          ) : null}
          {settings.order.includes("email") || settings.order.includes("sms") ? (
            <label className="whs2-field" htmlFor={patternId}>
              <span>Message format (optional)</span>
              <input
                id={patternId}
                defaultValue={settings.messagePattern ?? ""}
                placeholder="Acme code: (?<code>\d{6})"
                spellCheck={false}
                autoComplete="off"
                maxLength={512}
                onBlur={(event) =>
                  onChange({ ...settings, messagePattern: event.target.value.trim() || null })
                }
              />
            </label>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/**
 * Settings > Agents > Two-factor: the sites the user opted in to the
 * relay, and the order each tries its sources. A site that is off asks him instead. Seeds and
 * codes never appear here.
 */
export function TwoFactorSettings() {
  const { sites, save, importSeeds } = useOtpSettings();
  const [importNote, setImportNote] = useState<string | null>(null);
  const importId = useId();
  const [openOrigin, setOpenOrigin] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [invalid, setInvalid] = useState(false);
  const draftId = useId();

  const add = () => {
    const origin = normalizeSiteInput(draft);
    if (origin === null) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setDraft("");
    setOpenOrigin(origin);
    void save(newSettings(origin));
  };

  const onImport = async (file: File | undefined) => {
    if (file === undefined) return;
    const format = file.name.toLowerCase().endsWith(".csv") ? "csv" : "json";
    const stored = await importSeeds(format, await file.text());
    setImportNote(
      stored === null
        ? "Could not read that export."
        : stored === 1
          ? "Saved 1 authenticator seed."
          : `Saved ${stored} authenticator seeds.`,
    );
  };

  return (
    <section className="whs2" aria-label="Two-factor">
      <header className="whs2-head">
        <h3 className="whs2-title">Two-factor</h3>
        <p className="whs2-lead">
          Agents may read a code for the sites you turn on. The browser types it; the agent only
          learns that it worked.
        </p>
      </header>
      {sites === null ? null : sites.length === 0 ? (
        <p className="whs2-empty">
          No sites yet. Add one below, or an agent will ask you each time.
        </p>
      ) : (
        <ul className="whs2-list">
          {sites.map((site) => (
            <SiteRow
              key={site.origin}
              settings={site}
              open={openOrigin === site.origin}
              onToggleOpen={() => setOpenOrigin(openOrigin === site.origin ? null : site.origin)}
              onChange={(next) => void save(next)}
            />
          ))}
        </ul>
      )}
      <form
        className="whs2-new"
        onSubmit={(event) => {
          event.preventDefault();
          add();
        }}
      >
        <label htmlFor={draftId} className="whs2-new-label">
          Add a site
        </label>
        <input
          id={draftId}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            setInvalid(false);
          }}
          placeholder="login.example.com"
          spellCheck={false}
          autoComplete="off"
          aria-invalid={invalid}
        />
        <button type="submit" className="whs2-button">
          Add
        </button>
        {invalid ? (
          <p className="whs2-error">Use the site's https address, such as login.example.com.</p>
        ) : null}
      </form>
      <div className="whs2-new">
        <label htmlFor={importId} className="whs2-new-label">
          Import authenticator seeds
        </label>
        <input
          id={importId}
          type="file"
          accept=".csv,.json,application/json,text/csv"
          onChange={(event) => {
            void onImport(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
        {importNote === null ? (
          <p className="whs2-lead">
            Pick an unencrypted Bitwarden export. Seeds stay on this computer.
          </p>
        ) : (
          <p className="whs2-lead" role="status">
            {importNote}
          </p>
        )}
      </div>
    </section>
  );
}
