/* oxlint-disable shadcn/no-unknown-classes -- Settings classes are defined in the Carbon Copy skin. */
import type { AgentGrant, SearchEngine, SlpBrowserBridge } from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { SettingsSection } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";

import { ApprovalSettingsSection } from "../../approvals";
import { AdoptSettings } from "../../adopt";
import { NativePanel } from "../../native";
import { TwoFactorSettings } from "../../secrets";
import { AgentAuditList } from "../agents";
import { SEARCH_ENGINE_CHOICES } from "../commandBar/omnibox";
import { ImportWizard } from "../import/ImportWizard";
import { AgentContextSettingsSection } from "../panel";
import { grantAllowLabel, grantStateLabel } from "./grantLabels";

function AgentGrantsList(props: { readonly bridge: SlpBrowserBridge }) {
  const { bridge } = props;
  const [grants, setGrants] = useState<ReadonlyArray<AgentGrant> | null>(null);
  const [error, setError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reads the outside agents' grants from the desktop bridge, which is outside React.
  useEffect(() => {
    let cancelled = false;
    bridge.listAgentGrants().then(
      (result) => {
        if (!cancelled) setGrants(result.grants);
      },
      (cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [bridge]);

  const act = (run: () => Promise<void>) => {
    void run()
      .then(() => bridge.listAgentGrants())
      .then(
        (result) => setGrants(result.grants),
        (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)),
      );
  };

  if (error !== null) {
    return <p className="px-3 py-3 text-destructive-foreground text-sm sm:px-4">{error}</p>;
  }
  if (grants === null) return null;
  if (grants.length === 0) {
    return (
      <p className="px-3 py-3 text-muted-foreground text-sm sm:px-4">
        No agent from another machine or app has asked for this browser yet.
      </p>
    );
  }
  return (
    <ul className="wh-settings-list">
      {grants.map((grant) => (
        <li key={grant.clientId} className="wh-settings-row">
          <span className="wh-agent-avatar" aria-hidden="true">
            {grant.clientName.slice(0, 1).toUpperCase()}
          </span>
          <div className="min-w-0 flex-1">
            <p className="wh-settings-row-title">
              {grant.clientName}
              {grant.machine === null ? null : <span> on {grant.machine}</span>}
            </p>
            <p
              className={`wh-settings-state is-${grant.awaitingApproval ? "waiting" : grant.state}`}
            >
              {grantStateLabel(grant)}
            </p>
          </div>
          {grant.state === "active" ? null : (
            <Button
              size="xs"
              variant="outline"
              onClick={() => act(() => bridge.resumeAgentGrant({ clientId: grant.clientId }))}
            >
              {grantAllowLabel(grant)}
            </Button>
          )}
          {grant.state === "revoked" ? null : (
            <button
              type="button"
              className="wh-settings-revoke"
              onClick={() => act(() => bridge.revokeAgentGrant({ clientId: grant.clientId }))}
            >
              Revoke
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

function SearchEngineRow(props: { readonly bridge: SlpBrowserBridge }) {
  const { bridge } = props;
  const [engine, setEngine] = useState<SearchEngine | null>(null);
  const [suggestions, setSuggestions] = useState(true);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reads the browser settings from the desktop bridge, which is outside React.
  useEffect(() => {
    let cancelled = false;
    bridge.getSettings().then(
      (settings) => {
        if (cancelled) return;
        setEngine(settings.defaultSearchEngine);
        setSuggestions(settings.searchSuggestions);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [bridge]);

  const choose = (next: SearchEngine) => {
    setEngine(next);
    void bridge
      .getSettings()
      .then((settings) => bridge.setSettings({ ...settings, defaultSearchEngine: next }))
      .catch(() => undefined);
  };

  const chooseSuggestions = (next: boolean) => {
    setSuggestions(next);
    void bridge
      .getSettings()
      .then((settings) => bridge.setSettings({ ...settings, searchSuggestions: next }))
      .catch(() => undefined);
  };

  return (
    <>
      <div className="wh-settings-row">
        <div className="min-w-0 flex-1">
          <p className="wh-settings-row-title">Search engine</p>
        </div>
        <select
          className="h-8 rounded-md border border-input bg-background px-2 text-sm text-foreground"
          aria-label="Search engine"
          value={engine ?? "google"}
          disabled={engine === null}
          onChange={(event) => choose(event.target.value as SearchEngine)}
        >
          {SEARCH_ENGINE_CHOICES.map((choice) => (
            <option key={choice.id} value={choice.id}>
              {choice.label}
            </option>
          ))}
        </select>
      </div>
      <div className="wh-settings-row">
        <div className="min-w-0 flex-1">
          <p className="wh-settings-row-title">Search suggestions</p>
          <p className="text-muted-foreground text-xs">Sends what you type to the search engine.</p>
        </div>
        <Switch
          aria-label="Search suggestions"
          checked={suggestions}
          disabled={engine === null}
          onCheckedChange={(checked: boolean) => chooseSuggestions(checked)}
        />
      </div>
    </>
  );
}

function ArcImportSection(props: { readonly bridge: SlpBrowserBridge }) {
  const [open, setOpen] = useState(false);
  return open ? (
    <ImportWizard bridge={props.bridge} onDone={() => setOpen(false)} />
  ) : (
    <div className="wh-settings-row">
      <p className="wh-settings-note">
        Spaces, pinned tabs, favorites, history and saved passwords.
      </p>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        Import from Arc
      </Button>
    </div>
  );
}

/** Wheelhouse's sections of Settings > Browser. Renders nothing outside the fork's desktop app. */
export function SlpBrowserSettingsSections() {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge?.slpBrowser;
  if (bridge === undefined) return null;
  return (
    <div className="wh wh-settings">
      <SettingsSection title="Agent context" hideTitle>
        <AgentContextSettingsSection bridge={bridge} />
      </SettingsSection>
      <SettingsSection title="Search">
        <SearchEngineRow bridge={bridge} />
      </SettingsSection>
      <SettingsSection title="Agents" id="agents">
        <AgentGrantsList bridge={bridge} />
        <ApprovalSettingsSection />
        <TwoFactorSettings />
        <NativePanel />
        <AgentAuditList bridge={bridge} />
      </SettingsSection>
      <SettingsSection title="Wheelhouse">
        <AdoptSettings />
      </SettingsSection>
      <SettingsSection title="Import from Arc">
        <ArcImportSection bridge={bridge} />
      </SettingsSection>
    </div>
  );
}
