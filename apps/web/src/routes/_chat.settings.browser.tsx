import { createFileRoute } from "@tanstack/react-router";
import { BrowserSettingsPanel } from "../components/settings/IntegrationsSettings";
import { SlpBrowserSettingsSections } from "../fork/browser/settings/SlpBrowserSettingsSections";

export const Route = createFileRoute("/_chat/settings/browser")({
  component: () => <BrowserSettingsPanel extraSections={<SlpBrowserSettingsSections />} />,
});
