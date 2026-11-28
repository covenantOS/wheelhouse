/**
 * The phone's alert for an ask. The push relay lives upstream in
 * `AgentAwarenessRelay`; until it carries `human_ask`, the phone raises the notification itself
 * when the inbox says a question arrived.
 */
import * as Notifications from "expo-notifications";

export const AGENT_ALERT_CHANNEL = "agent-alerts";

export interface AskAlert {
  readonly askId: string;
  readonly environmentId: string;
  readonly question: string;
  readonly agent: string;
}

/** The notification body. Kept short so it reads on a lock screen. */
export function askAlertBody(input: { readonly question: string; readonly agent: string }): string {
  return `${input.agent}: ${input.question}`;
}

export async function notifyAskArrived(input: AskAlert): Promise<boolean> {
  try {
    const permissions = await Notifications.getPermissionsAsync();
    if (!permissions.granted) return false;
    await Notifications.scheduleNotificationAsync({
      content: {
        title: "An agent needs you",
        body: askAlertBody(input),
        data: { askId: input.askId, environmentId: input.environmentId, lane: "human" },
      },
      trigger: null,
    });
    return true;
  } catch {
    return false;
  }
}

/** The asks that arrived since the phone last looked. */
export function newAskIds(
  previous: ReadonlyArray<string>,
  current: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const seen = new Set(previous);
  return current.filter((id) => !seen.has(id));
}
