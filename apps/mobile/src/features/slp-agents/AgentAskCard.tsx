/**
 * The ask card on the phone. every kind the user can be asked shows
 * here, with the same default and the same clock as the browser sheet.
 */
import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";

import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import {
  EMPTY_DRAFT,
  KIND_LABEL,
  answerFor,
  answerReady,
  approvedCount,
  fallbackLabel,
  formFields,
  initialBatchRows,
  picksOf,
  secondsUntilPhone,
  secondsUntilTimeout,
  setAllBatchVerdicts,
  setBatchVerdict,
  type AskDraft,
  type BatchRowState,
  type HumanPendingAsk,
} from "./model";

export interface AgentAskCardProps {
  readonly pending: HumanPendingAsk;
  readonly nowMs: number;
  readonly onAnswer: (
    value: unknown,
    remember: "none" | "site" | "agent",
    batch?: ReadonlyArray<{
      readonly rowId: string;
      readonly verdict: "approve" | "edit" | "skip";
      readonly edited: string | null;
    }>,
  ) => void;
}

export function AgentAskCard({ pending, nowMs, onAnswer }: AgentAskCardProps) {
  const ask = pending.ask;
  const kind = ask.kind;
  const [remember, setRemember] = useState<"none" | "site" | "agent">("none");
  const [draft, setDraft] = useState<AskDraft>(EMPTY_DRAFT);
  const [batch, setBatch] = useState<ReadonlyArray<BatchRowState>>(() => initialBatchRows(kind));
  const [editingRow, setEditingRow] = useState<string | null>(null);

  const phoneIn = secondsUntilPhone(pending, nowMs);
  const timeoutIn = secondsUntilTimeout(pending, nowMs);
  const picks = picksOf(ask);
  const update = (patch: Partial<AskDraft>) => setDraft((current) => ({ ...current, ...patch }));
  const answer = (value: unknown) => onAnswer(value, remember);
  const submit = () => answer(answerFor(kind, draft));
  const ready = answerReady(kind, draft);
  const pickOne = (id: string) => update({ selected: [id], path: "" });
  const toggle = (id: string, multiple: boolean) =>
    update({
      selected: multiple
        ? draft.selected.includes(id)
          ? draft.selected.filter((entry) => entry !== id)
          : [...draft.selected, id]
        : [id],
    });

  const answerBatch = () => {
    onAnswer(
      ask.default,
      remember,
      batch.map((entry) => ({
        rowId: entry.row.id,
        verdict: entry.verdict,
        edited: entry.edited,
      })),
    );
  };

  return (
    <View className="gap-3 rounded-2xl border border-secondary-border bg-grouped-card p-4">
      <View className="flex-row items-center justify-between gap-2">
        <AppText className="text-xs font-semibold text-primary-text">
          {KIND_LABEL[kind._tag]}
        </AppText>
        <AppText className="text-xs text-foreground-muted">
          {pending.escalated ? "On your phone" : `Phone in ${phoneIn} s`}
        </AppText>
      </View>
      <AppText className="text-base font-semibold text-foreground">{ask.question}</AppText>
      <AppText className="text-xs text-foreground-muted">
        {ask.agent.replace(/^thread:/, "")} ·{" "}
        {timeoutIn > 0 ? `${timeoutIn} s left` : "Answering itself"}
      </AppText>

      {kind._tag === "Confirm" ? (
        <View className="flex-row gap-2">
          <Button label="Yes" tone="primary" onPress={() => answer(true)} />
          <Button label="No" tone="secondary" onPress={() => answer(false)} />
        </View>
      ) : null}

      {kind._tag === "Choice" ||
      kind._tag === "PickTab" ||
      kind._tag === "PickElement" ||
      kind._tag === "PickFile" ? (
        <View className="gap-2">
          {kind._tag === "Choice"
            ? kind.options.map((option) => (
                <Pressable
                  key={option.id}
                  accessibilityRole={kind.multiple ? "checkbox" : "radio"}
                  accessibilityState={{ checked: draft.selected.includes(option.id) }}
                  onPress={() => toggle(option.id, kind.multiple)}
                  className="rounded-xl border border-secondary-border bg-secondary px-3 py-3"
                >
                  <AppText className="text-sm text-secondary-foreground">
                    {draft.selected.includes(option.id) ? "● " : "○ "}
                    {option.label}
                  </AppText>
                </Pressable>
              ))
            : picks.map((pick) => (
                <Pressable
                  key={pick.id}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: draft.selected.includes(pick.id) }}
                  onPress={() => pickOne(pick.id)}
                  className="rounded-xl border border-secondary-border bg-secondary px-3 py-3"
                >
                  <AppText className="text-sm text-secondary-foreground">
                    {draft.selected.includes(pick.id) ? "● " : "○ "}
                    {pick.label}
                  </AppText>
                  {pick.detail === null ? null : (
                    <AppText className="text-xs text-foreground-muted">{pick.detail}</AppText>
                  )}
                </Pressable>
              ))}
          {kind._tag === "Choice" || picks.length > 0 ? null : (
            <AppText className="text-xs text-foreground-muted">
              The agent sent no candidates.
            </AppText>
          )}
          {kind._tag === "PickFile" ? (
            <TextInput
              value={draft.path}
              onChangeText={(value) => update({ path: value, selected: [] })}
              placeholder="Or paste a file path"
              placeholderTextColor="#8b8b93"
              autoCapitalize="none"
              autoCorrect={false}
              className="min-h-12 rounded-xl border border-input-border bg-input px-3 py-2 text-base text-foreground"
            />
          ) : null}
          <Button label="Answer" tone="primary" disabled={!ready} onPress={submit} />
        </View>
      ) : null}

      {kind._tag === "Text" ? (
        <View className="gap-2">
          <TextInput
            multiline={kind.multiline}
            value={draft.text}
            onChangeText={(value) => update({ text: value })}
            placeholder="Your answer"
            placeholderTextColor="#8b8b93"
            className="min-h-20 rounded-xl border border-input-border bg-input px-3 py-2 text-base text-foreground"
          />
          <Button label="Answer" tone="primary" disabled={!ready} onPress={submit} />
        </View>
      ) : null}

      {kind._tag === "Number" ? (
        <View className="gap-2">
          <TextInput
            keyboardType="number-pad"
            value={draft.number}
            onChangeText={(value) => update({ number: value })}
            placeholder="Your answer"
            placeholderTextColor="#8b8b93"
            className="min-h-12 rounded-xl border border-input-border bg-input px-3 py-2 text-base text-foreground"
          />
          <Button label="Answer" tone="primary" disabled={!ready} onPress={submit} />
        </View>
      ) : null}

      {kind._tag === "Form" ? (
        <View className="gap-2">
          {formFields(kind.schema).map((field) => (
            <View key={field.name} className="gap-1">
              <AppText className="text-xs text-foreground-muted">
                {field.title}
                {field.required ? " (required)" : ""}
              </AppText>
              <AppTextInput
                value={draft.form[field.name] ?? ""}
                onChangeText={(value) => update({ form: { ...draft.form, [field.name]: value } })}
              />
            </View>
          ))}
          <Button label="Answer" tone="primary" disabled={!ready} onPress={submit} />
        </View>
      ) : null}

      {kind._tag === "ApproveBatch" ? (
        <View className="gap-2">
          <View className="flex-row items-center justify-between">
            <AppText className="text-xs text-foreground-muted">{batch.length} rows</AppText>
            <View className="flex-row gap-2">
              <Button
                label="Approve all"
                size="compact"
                tone="text"
                onPress={() => setBatch((current) => setAllBatchVerdicts(current, "approve"))}
              />
              <Button
                label="Skip all"
                size="compact"
                tone="text"
                onPress={() => setBatch((current) => setAllBatchVerdicts(current, "skip"))}
              />
            </View>
          </View>
          {batch.map((entry) => (
            <View
              key={entry.row.id}
              className="gap-1 rounded-xl border border-secondary-border bg-secondary p-3"
            >
              <AppText className="text-sm font-medium text-secondary-foreground">
                {entry.row.title}
              </AppText>
              {editingRow === entry.row.id ? (
                <TextInput
                  multiline
                  value={entry.edited ?? entry.row.preview}
                  onChangeText={(value) =>
                    setBatch((current) => setBatchVerdict(current, entry.row.id, "edit", value))
                  }
                  className="min-h-16 rounded-lg border border-input-border bg-input px-3 py-2 text-sm text-foreground"
                />
              ) : (
                <AppText className="text-xs text-foreground-muted">
                  {entry.edited ?? entry.row.preview}
                </AppText>
              )}
              <View className="flex-row gap-2">
                <Button
                  label="Approve"
                  size="compact"
                  tone={entry.verdict === "approve" ? "primary" : "text"}
                  onPress={() =>
                    setBatch((current) => setBatchVerdict(current, entry.row.id, "approve"))
                  }
                />
                <Button
                  label="Edit"
                  size="compact"
                  tone={entry.verdict === "edit" ? "primary" : "text"}
                  onPress={() => {
                    setEditingRow(entry.row.id);
                    setBatch((current) =>
                      setBatchVerdict(current, entry.row.id, "edit", entry.row.preview),
                    );
                  }}
                />
                <Button
                  label="Skip"
                  size="compact"
                  tone={entry.verdict === "skip" ? "primary" : "text"}
                  onPress={() =>
                    setBatch((current) => setBatchVerdict(current, entry.row.id, "skip"))
                  }
                />
              </View>
            </View>
          ))}
          <Button
            label={`Send ${approvedCount(batch)} of ${batch.length}`}
            tone="primary"
            onPress={answerBatch}
          />
        </View>
      ) : null}

      {kind._tag === "Review" ? (
        <View className="gap-2">
          {kind.view === "diff" ? (
            <View className="gap-2">
              <View className="rounded-xl border border-secondary-border bg-secondary p-3">
                <AppText className="text-xs text-foreground-muted">Before</AppText>
                <AppText className="text-sm text-secondary-foreground">
                  {String((kind.content as { readonly before?: unknown }).before ?? "")}
                </AppText>
              </View>
              <View className="rounded-xl border border-secondary-border bg-secondary p-3">
                <AppText className="text-xs text-foreground-muted">After</AppText>
                <AppText className="text-sm text-secondary-foreground">
                  {String((kind.content as { readonly after?: unknown }).after ?? "")}
                </AppText>
              </View>
            </View>
          ) : (
            <AppText className="text-sm text-secondary-foreground">
              {kind.view === "table"
                ? "A table to check. Open the browser to edit it."
                : "A live tab is open for this review."}
            </AppText>
          )}
          <TextInput
            multiline
            value={draft.note}
            onChangeText={(value) => update({ note: value })}
            placeholder="What should change? Leave empty if it looks right."
            placeholderTextColor="#8b8b93"
            className="min-h-16 rounded-xl border border-input-border bg-input px-3 py-2 text-base text-foreground"
          />
          <View className="flex-row gap-2">
            <Button
              label="Send changes"
              tone="secondary"
              disabled={draft.note.trim() === ""}
              onPress={submit}
            />
            <Button label="Looks right" tone="primary" onPress={() => answer("approved")} />
          </View>
        </View>
      ) : null}

      <View className="flex-row items-center gap-3">
        <Pressable
          accessibilityRole="radio"
          accessibilityState={{ checked: remember === "site" }}
          onPress={() => setRemember("site")}
        >
          <AppText className="text-xs text-foreground-muted">Always for this site</AppText>
        </Pressable>
        <Pressable
          accessibilityRole="radio"
          accessibilityState={{ checked: remember === "agent" }}
          onPress={() => setRemember("agent")}
        >
          <AppText className="text-xs text-foreground-muted">Always for this agent</AppText>
        </Pressable>
      </View>
      <AppText className="text-xs text-foreground-muted">Auto-answer: {fallbackLabel(ask)}</AppText>
    </View>
  );
}
