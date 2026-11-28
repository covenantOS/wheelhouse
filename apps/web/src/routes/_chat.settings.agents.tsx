import { createFileRoute } from "@tanstack/react-router";

// Agents is a section of /settings/browser; the settings route redirects links to it.
export const Route = createFileRoute("/_chat/settings/agents")({});
