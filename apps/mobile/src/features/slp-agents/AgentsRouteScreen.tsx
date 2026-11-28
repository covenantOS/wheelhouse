/**
 * The phone's Agents screen. Shows active agent runs,
 * answers what they ask, stops a run from the phone, and reads the receipt of what he answered.
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { PreviewStreamWebView } from "../browser/PreviewStreamWebView";
import { useEnvironments } from "../../state/environments";
import { usePreviewStreamAccess } from "../../state/preview";
import { AgentAskCard } from "./AgentAskCard";
import {
  answerFromPhone,
  humanFetch,
  humanRequestInit,
  notePhonePresence,
  stopRunFromPhone,
  toDeviceHubAccess,
} from "./humanApi";
import {
  DEVICE_LABEL,
  type HumanPendingAsk,
  type HumanPresence,
  type HumanReceipt,
  type PhoneRun,
} from "./model";
import { newAskIds, notifyAskArrived } from "./notifications";

const POLL_MS = 3_000;
const EMPTY_ENVIRONMENT = "" as EnvironmentId;

interface PendingPayload {
  readonly asks: ReadonlyArray<HumanPendingAsk>;
  readonly presence: ReadonlyArray<HumanPresence>;
}

interface RunsPayload {
  readonly runs: ReadonlyArray<PhoneRun>;
}

interface ReceiptsPayload {
  readonly receipts: ReadonlyArray<HumanReceipt>;
}

type Tab = "runs" | "inbox" | "receipts";

export function AgentsRouteScreen() {
  const { environments } = useEnvironments();
  const environmentId = environments[0]?.environmentId ?? EMPTY_ENVIRONMENT;
  const { access } = usePreviewStreamAccess(environmentId);
  const human = useMemo(() => toDeviceHubAccess(access), [access]);

  const [tab, setTab] = useState<Tab>("runs");
  const [asks, setAsks] = useState<ReadonlyArray<HumanPendingAsk>>([]);
  const [presence, setPresence] = useState<ReadonlyArray<HumanPresence>>([]);
  const [receipts, setReceipts] = useState<ReadonlyArray<HumanReceipt>>([]);
  const seenAskIds = useRef<ReadonlyArray<string>>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [live, setLive] = useState<{ readonly threadId: string; readonly tabId: string } | null>(
    null,
  );
  const [offline, setOffline] = useState(false);
  const [runs, setRuns] = useState<ReadonlyArray<PhoneRun>>([]);

  const load = useCallback(async () => {
    if (human === null) return;
    const pending = await humanFetch<PendingPayload>(
      human,
      "/pending",
      humanRequestInit(human, "GET"),
    );
    if (pending === null) {
      setOffline(true);
      return;
    }
    setOffline(false);
    setAsks(pending.asks);
    setPresence(pending.presence);
    const active = await humanFetch<RunsPayload>(human, "/runs", humanRequestInit(human, "GET"));
    if (active !== null) setRuns(active.runs);
    const settled = await humanFetch<ReceiptsPayload>(
      human,
      "/receipts",
      humanRequestInit(human, "GET"),
    );
    if (settled !== null) setReceipts(settled.receipts);
    const arrived = newAskIds(
      seenAskIds.current,
      pending.asks.map((entry) => entry.ask.id),
    );
    seenAskIds.current = pending.asks.map((entry) => entry.ask.id);
    for (const id of arrived) {
      const entry = pending.asks.find((candidate) => candidate.ask.id === id);
      if (entry === undefined) continue;
      void notifyAskArrived({
        askId: entry.ask.id,
        environmentId,
        question: entry.ask.question,
        agent: entry.ask.agent.replace(/^thread:/, ""),
      });
    }
  }, [human, environmentId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Polls the fork server while the screen is open and keeps the clock on the cards.
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- The first poll fills the inbox from the server, which only an effect can reach.
    void load();
    const poll = setInterval(() => {
      void load();
    }, POLL_MS);
    const clock = setInterval(() => setNowMs(Date.now()), 1_000);
    if (human !== null) void notePhonePresence(human);
    return () => {
      clearInterval(poll);
      clearInterval(clock);
    };
  }, [load, human]);

  const answer = useCallback(
    async (
      pending: HumanPendingAsk,
      value: unknown,
      remember: "none" | "site" | "agent",
      batch?: ReadonlyArray<{
        readonly rowId: string;
        readonly verdict: "approve" | "edit" | "skip";
        readonly edited: string | null;
      }>,
    ) => {
      if (human === null) return;
      await answerFromPhone(human, {
        askId: pending.ask.id,
        value,
        remember,
        batch: batch ?? null,
      });
      await load();
    },
    [human, load],
  );

  const stop = useCallback(
    async (run: PhoneRun) => {
      if (human === null) return;
      await stopRunFromPhone(human, { threadId: run.threadId, leaseId: run.leaseId });
      await load();
    },
    [human, load],
  );

  const stopAll = useCallback(async () => {
    if (human === null) return;
    await stopRunFromPhone(human, { all: true });
    await load();
  }, [human, load]);

  const device = presence.reduce<HumanPresence | null>((best, entry) => {
    if (best === null || entry.lastInputAt > best.lastInputAt) return entry;
    return best;
  }, null);

  return (
    <SettingsScreen title="Agents">
      <View className="flex-1 gap-3 p-4">
        <View className="flex-row items-center gap-2">
          <TabButton label="Runs" active={tab === "runs"} onPress={() => setTab("runs")} />
          <TabButton label="Inbox" active={tab === "inbox"} onPress={() => setTab("inbox")} />
          <TabButton
            label="Receipts"
            active={tab === "receipts"}
            onPress={() => setTab("receipts")}
          />
        </View>
        {offline ? (
          <AppText className="text-xs text-foreground-muted">
            The inbox connection dropped. Retrying.
          </AppText>
        ) : null}
        <AppText className="text-xs text-foreground-muted">
          {asks.length === 0
            ? "No agent is waiting on you."
            : `${asks.length} waiting. ${device === null ? "Waiting on your browser" : `You are on ${DEVICE_LABEL[device.device].toLowerCase()}`}.`}
        </AppText>

        {tab === "runs" ? (
          <ScrollView className="flex-1" contentContainerStyle={{ gap: 12 }}>
            {runs.length === 0 ? (
              <EmptyState
                title="No agent is working"
                detail="The tabs your agents work in show up here."
              />
            ) : null}
            {runs.map((run) => (
              <View
                key={run.key}
                className="gap-2 rounded-2xl border border-secondary-border bg-grouped-card p-4"
              >
                <View className="flex-row items-center justify-between gap-2">
                  <AppText className="text-sm font-semibold text-foreground">{run.label}</AppText>
                  <AppText className="text-xs text-foreground-muted">
                    {run.humanControl ? "You have control" : run.driving ? "Working" : "Idle"}
                  </AppText>
                </View>
                <AppText className="text-xs text-foreground-muted">
                  {run.waitingAsks} question{run.waitingAsks === 1 ? "" : "s"} waiting
                </AppText>
                <View className="flex-row gap-2">
                  {run.threadId === null ? null : (
                    <Button
                      label="Watch the tab"
                      tone="secondary"
                      onPress={() => setLive({ threadId: run.threadId!, tabId: run.tabId })}
                    />
                  )}
                  <Button label="Stop run" tone="danger" onPress={() => void stop(run)} />
                </View>
              </View>
            ))}
            {runs.length > 0 ? (
              <Button label="Stop all" tone="danger" onPress={() => void stopAll()} />
            ) : null}
          </ScrollView>
        ) : null}

        {tab === "inbox" ? (
          <ScrollView className="flex-1" contentContainerStyle={{ gap: 12 }}>
            {asks.length === 0 ? (
              <EmptyState title="Nothing waiting" detail="Questions from agents land here." />
            ) : null}
            {asks.map((pending) => (
              <AgentAskCard
                key={pending.ask.id}
                pending={pending}
                nowMs={nowMs}
                onAnswer={(value, remember, batch) => void answer(pending, value, remember, batch)}
              />
            ))}
          </ScrollView>
        ) : null}

        {tab === "receipts" ? (
          <ScrollView className="flex-1" contentContainerStyle={{ gap: 8 }}>
            {receipts.length === 0 ? (
              <EmptyState
                title="No receipts yet"
                detail="Every answer you give leaves a receipt."
              />
            ) : null}
            {receipts.map((receipt) => (
              <View
                key={receipt.ask.id}
                className="gap-1 rounded-xl border border-secondary-border bg-grouped-card p-3"
              >
                <AppText className="text-sm text-foreground">{receipt.ask.question}</AppText>
                <AppText className="text-xs text-foreground-muted">
                  {receipt.status === "answered"
                    ? "Answered"
                    : receipt.status === "timed_out"
                      ? "Answered itself"
                      : "Stopped"}
                  {receipt.answer === null
                    ? ""
                    : ` on ${DEVICE_LABEL[(receipt.answer.answeredOn as "browser") ?? "browser"] ?? receipt.answer.answeredOn}`}
                </AppText>
              </View>
            ))}
          </ScrollView>
        ) : null}

        {live === null ? null : (
          <View className="h-64 overflow-hidden rounded-2xl border border-secondary-border">
            <PreviewStreamWebView
              environmentId={environmentId}
              threadId={live.threadId}
              tabId={live.tabId}
              interactive
              background="#ffffff"
            />
          </View>
        )}
      </View>
    </SettingsScreen>
  );
}

function TabButton({
  label,
  active,
  onPress,
}: {
  readonly label: string;
  readonly active: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      className={`rounded-full px-4 py-2 ${active ? "bg-primary" : "bg-secondary"}`}
    >
      <AppText
        className={`text-sm ${active ? "text-primary-foreground" : "text-secondary-foreground"}`}
      >
        {label}
      </AppText>
    </Pressable>
  );
}
