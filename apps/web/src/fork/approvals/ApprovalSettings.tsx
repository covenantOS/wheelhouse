/* oxlint-disable shadcn/no-unknown-classes -- Settings classes are defined in the Carbon Copy skin. */
import {
  DEFAULT_APPROVAL_SETTINGS,
  grantIsLive,
  type ApprovalGrant,
  type ApprovalSettings,
} from "@t3tools/contracts";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { useNowSecond } from "~/hooks/useNowSecond";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";

import { Textarea } from "~/components/ui/textarea";

import { useApprovals } from "./client";
import { parseScriptHosts } from "./model";

const DEFAULT_SCRIPT_HOSTS = DEFAULT_APPROVAL_SETTINGS.scriptsAllowed ?? [];

const YOLO_PEOPLE: ReadonlyArray<readonly [ApprovalSettings["yoloPeople"], string]> = [
  ["confirm-customers", "One click before customers"],
  ["ask-customers", "Ask before customers"],
  ["ask", "Ask before any message"],
];

const MODE_WINDOWS: ReadonlyArray<readonly [ApprovalSettings["modeDefaultWindow"], string]> = [
  ["day", "Until midnight"],
  ["hour", "For one hour"],
];

const labelOf = <A extends string>(options: ReadonlyArray<readonly [A, string]>, value: A) =>
  options.find(([key]) => key === value)?.[1] ?? value;

function grantCoverageLabel(grant: ApprovalGrant): string {
  switch (grant.coverage._tag) {
    case "Mode":
      return grant.coverage.mode === "yolo" ? "YOLO" : "Allow everything";
    case "Classes":
      return `Allow ${grant.coverage.classes.join(", ")}`;
    case "Action":
      return grant.coverage.operation === null
        ? `Allow ${grant.coverage.toolName}`
        : `Allow ${grant.coverage.toolName} ${grant.coverage.operation}`;
  }
}

function grantScopeLabel(grant: ApprovalGrant): string {
  const agent =
    grant.agent._tag === "AllAgents"
      ? "every agent"
      : grant.agent._tag === "Agent"
        ? grant.agent.agent.replace(/^[a-z]+:/, "")
        : `persona ${grant.agent.personaId}`;
  const site = grant.site._tag === "AllSites" ? "every site" : grant.site.origins.join(", ");
  const until =
    grant.window._tag === "Always"
      ? "until you revoke it"
      : grant.window._tag === "Run"
        ? "for one run"
        : `until ${new Date(grant.window.until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  return `${agent}, ${site}, ${until}`;
}

function ScriptsAllowedRow(props: {
  readonly settings: ApprovalSettings;
  readonly save: (settings: ApprovalSettings) => Promise<unknown>;
}) {
  const { settings, save } = props;
  const saved = settings.scriptsAllowed ?? DEFAULT_SCRIPT_HOSTS;
  const savedText = saved.join("\n");
  const [text, setText] = useState(savedText);
  const draft = parseScriptHosts(text);
  const commit = () => {
    if (draft.invalid.length > 0) return;
    if (draft.hosts.join("\n") === savedText) return;
    void save({ ...settings, scriptsAllowed: draft.hosts });
  };
  const isDefault = savedText === DEFAULT_SCRIPT_HOSTS.join("\n");
  return (
    <li className="wh-settings-row" data-scripts-allowed>
      <div className="min-w-0 flex-1">
        <p className="wh-settings-row-title">Scripts allowed</p>
        <p className="wh-settings-note">
          Sites where an agent's page-changing script runs under Allow everything. One host per
          line; *. covers subdomains. Reading scripts never ask.
        </p>
        {draft.invalid.length > 0 ? (
          <p className="wh-settings-state is-revoked" role="alert">
            Not a host: {draft.invalid.join(", ")}
          </p>
        ) : null}
      </div>
      <div className="flex w-64 shrink-0 flex-col items-end gap-1.5">
        <Textarea
          aria-label="Scripts allowed"
          aria-invalid={draft.invalid.length > 0 || undefined}
          size="sm"
          rows={4}
          spellCheck={false}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onBlur={commit}
        />
        {isDefault ? null : (
          <Button
            size="xs"
            variant="outline"
            onClick={() => void save({ ...settings, scriptsAllowed: [...DEFAULT_SCRIPT_HOSTS] })}
          >
            Reset to defaults
          </Button>
        )}
      </div>
    </li>
  );
}

/**
 * Settings > Agents > Approvals: how YOLO treats messages to people, how long a mode lasts when no
 * time is picked, the hosts where page-changing scripts count as ordinary changes, and every live
 * grant with its Revoke.
 */
export function ApprovalSettingsSection() {
  const approvals = useApprovals();
  const { settings, grants } = approvals.state;
  const now = useNowSecond();
  const live = grants.filter((grant) => grantIsLive(grant, now, null));

  if (!approvals.ready) {
    return approvals.offline ? (
      <p className="px-3 py-3 text-muted-foreground text-sm sm:px-4">
        Approvals are unavailable until the server answers.
      </p>
    ) : null;
  }

  return (
    <ul className="wh-settings-list" aria-label="Approvals">
      <li className="wh-settings-row">
        <div className="min-w-0 flex-1">
          <p className="wh-settings-row-title">YOLO and messages to people</p>
          <p className="wh-settings-note">Payments always ask.</p>
        </div>
        <Select
          value={settings.yoloPeople}
          onValueChange={(value) => {
            if (value === null) return;
            void approvals.updateSettings({ ...settings, yoloPeople: value });
          }}
        >
          <SelectTrigger
            aria-label="YOLO and messages to people"
            className="w-auto min-w-44 shrink-0"
            size="xs"
          >
            <SelectValue>{labelOf(YOLO_PEOPLE, settings.yoloPeople)}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {YOLO_PEOPLE.map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </li>
      <li className="wh-settings-row">
        <div className="min-w-0 flex-1">
          <p className="wh-settings-row-title">Allow everything and YOLO last</p>
        </div>
        <Select
          value={settings.modeDefaultWindow}
          onValueChange={(value) => {
            if (value === null) return;
            void approvals.updateSettings({ ...settings, modeDefaultWindow: value });
          }}
        >
          <SelectTrigger
            aria-label="Allow everything and YOLO last"
            className="w-auto min-w-44 shrink-0"
            size="xs"
          >
            <SelectValue>{labelOf(MODE_WINDOWS, settings.modeDefaultWindow)}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {MODE_WINDOWS.map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </li>
      <ScriptsAllowedRow
        key={(settings.scriptsAllowed ?? []).join("\n")}
        settings={settings}
        save={approvals.updateSettings}
      />
      {live.map((grant) => (
        <li key={grant.id} className="wh-settings-row" data-grant-id={grant.id}>
          <div className="min-w-0 flex-1">
            <p className="wh-settings-row-title">{grantCoverageLabel(grant)}</p>
            <p
              className={`wh-settings-state is-${grant.effect === "refuse" ? "revoked" : "active"}`}
            >
              {grant.effect === "refuse" ? "Refused for " : ""}
              {grantScopeLabel(grant)}
            </p>
          </div>
          <button
            type="button"
            className="wh-settings-revoke"
            onClick={() => void approvals.revoke(grant.id)}
          >
            Revoke
          </button>
        </li>
      ))}
      {live.length > 1 ? (
        <li className="wh-settings-row">
          <div className="min-w-0 flex-1" />
          <Button size="xs" variant="outline" onClick={() => void approvals.setMode("ask")}>
            End every window
          </Button>
        </li>
      ) : null}
    </ul>
  );
}
