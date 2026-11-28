/**
 * Where the "Browser" project lives on this machine.
 *
 * The agent panel's threads belong to a project named "Browser", rooted at
 * `Wheelhouse/agent` inside the user's home directory. T3 starts every provider in the project
 * root, so the files the fork writes there are what an agent reads on its first turn.
 */

const AGENT_PROJECT_DIR_NAME = "Wheelhouse";
const AGENT_PROJECT_SUBDIR = "agent";

export type JoinPath = (first: string, ...segments: readonly string[]) => string;

/** The project root for the current user. Same shape on Windows, macOS and Linux. */
export function resolveAgentProjectRoot(input: {
  readonly homeDirectory: string;
  readonly joinPath: JoinPath;
}): string {
  return input.joinPath(input.homeDirectory, AGENT_PROJECT_DIR_NAME, AGENT_PROJECT_SUBDIR);
}
