import { Switch } from "~/components/ui/switch";
import { cn } from "~/lib/utils";

import type { PanelSendMode, PanelTabContext } from "./panelSend.ts";

const MODE_LABEL: Record<Exclude<PanelSendMode, "none">, string> = {
  read: "Can read",
  act: "Can act",
};

function Favicon(props: { readonly faviconUrl: string | null; readonly origin: string | null }) {
  if (props.faviconUrl !== null && props.faviconUrl.length > 0) {
    return (
      <img
        src={props.faviconUrl}
        alt=""
        aria-hidden="true"
        className="size-4 shrink-0 rounded-sm object-contain"
      />
    );
  }
  const initial = (props.origin ?? "")
    .replace(/^https?:\/\//, "")
    .charAt(0)
    .toUpperCase();
  return (
    <span
      aria-hidden="true"
      className="flex size-4 shrink-0 items-center justify-center rounded-sm bg-muted text-3xs font-medium text-muted-foreground"
    >
      {initial}
    </span>
  );
}

export function PanelContextChip(props: {
  readonly tab: PanelTabContext | null;
  readonly faviconUrl: string | null;
  readonly shareThisTab: boolean;
  readonly mode: PanelSendMode;
  readonly onShareChange: (share: boolean) => void;
}) {
  const { tab } = props;
  if (tab === null) return null;
  const host = tab.origin === null ? null : tab.origin.replace(/^https?:\/\/(www\.)?/, "");

  return (
    <div
      data-slp-panel-context-chip=""
      className={cn(
        "flex min-w-0 items-center gap-2 rounded-lg border border-border px-2 py-1.5",
        props.shareThisTab ? "bg-card" : "bg-transparent",
      )}
    >
      <Favicon faviconUrl={props.faviconUrl} origin={tab.origin} />
      <span className="flex min-w-0 flex-1 flex-col leading-tight">
        <span className="truncate text-xs font-medium text-foreground">{tab.title}</span>
        {host !== null ? (
          <span className="truncate text-2xs text-muted-foreground">
            {host}
            {props.mode !== "none" ? ` · ${MODE_LABEL[props.mode]}` : ""}
          </span>
        ) : null}
      </span>
      <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-2xs text-muted-foreground">
        Share this tab
        <Switch
          size="sm"
          checked={props.shareThisTab}
          onCheckedChange={(checked: boolean) => props.onShareChange(checked)}
        />
      </label>
    </div>
  );
}
