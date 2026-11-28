export interface AgentPointerClick {
  readonly x: number;
  readonly y: number;
  readonly at: number;
}

export interface GuestMouseInput {
  readonly type: string;
  readonly x: number;
  readonly y: number;
}

export interface GuestKeyInput {
  readonly type: string;
  readonly isAutoRepeat?: boolean;
  readonly key: string;
  readonly control?: boolean;
  readonly shift?: boolean;
  readonly meta?: boolean;
  readonly alt?: boolean;
}

/** How long after the agent's own click a press at the same spot is still the agent's. */
export const AGENT_ECHO_WINDOW_MS = 400;
const AGENT_ECHO_DISTANCE_PX = 3;

const PRESS_TYPES = new Set(["mouseDown"]);

/**
 * A person pressed a mouse button on the page. Electron may report the agent's own CDP click
 * here too, so a press matching an agent click at the same spot moments before is the agent's.
 */
export const isHumanMousePress = (
  input: GuestMouseInput,
  agentClicks: ReadonlyArray<AgentPointerClick>,
  now: number,
): boolean => {
  if (!PRESS_TYPES.has(input.type)) return false;
  return !agentClicks.some(
    (click) =>
      now - click.at <= AGENT_ECHO_WINDOW_MS &&
      Math.abs(click.x - input.x) <= AGENT_ECHO_DISTANCE_PX &&
      Math.abs(click.y - input.y) <= AGENT_ECHO_DISTANCE_PX,
  );
};

const NAVIGATION_ONLY_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock"]);

/** A person typed into the page while the agent was not driving it. */
export const isHumanKeyPress = (input: GuestKeyInput, agentDrivingNow: boolean): boolean =>
  input.type === "keyDown" &&
  input.isAutoRepeat !== true &&
  !NAVIGATION_ONLY_KEYS.has(input.key) &&
  !agentDrivingNow;

/** Ctrl+Shift+Backspace (Cmd or Ctrl on macOS): Stop all agents, wherever focus is in the app. */
export const isStopAllChord = (input: GuestKeyInput, platform: NodeJS.Platform): boolean =>
  input.type === "keyDown" &&
  input.key === "Backspace" &&
  input.shift === true &&
  input.alt !== true &&
  (platform === "darwin" ? input.meta === true || input.control === true : input.control === true);
