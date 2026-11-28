import type { ForkShellContribution } from "../slots";

import "../design/tokens.css";
import "../design/design.css";
import "./personas.css";

import { personaCommandProvider } from "./commandProvider";
import { FanoutStrip } from "./FanoutStrip";
import { PersonaPanelTop } from "./PersonaPicker";

/**
 * "/" in the command bar and a chip in the panel pick
 * a persona; a strip above the address bar shows a running fan-out and opens its board in the panel.
 */
export const contribution: ForkShellContribution = {
  id: "personas",
  panelTop: PersonaPanelTop,
  statusStrip: FanoutStrip,
  commandProviders: [personaCommandProvider],
};

export type { FanoutJob, FanoutRow } from "./fanoutModel";
export type { PersonaPrelude, PersonaView } from "./personaCatalog";
