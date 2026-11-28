import { AgentsPill } from "./AgentsPill";

/**
 * The Agents pill in the T3 window, so agents driving browser tabs stay visible and stoppable
 * from the chat window too. Renders nothing outside the fork's desktop app or while no agent works.
 */
export function T3WindowAgentsPill() {
  return (
    <div className="pointer-events-none fixed top-2 left-1/2 z-50 -translate-x-1/2 [&>*]:pointer-events-auto">
      <AgentsPill />
    </div>
  );
}
