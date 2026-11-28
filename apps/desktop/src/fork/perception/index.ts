import * as Layer from "effect/Layer";

import { layerAgentLink } from "../browser/agents/AgentLeaseRegistry.ts";
import { layer as perceptionTap } from "./PerceptionTap.ts";

export const layer = perceptionTap.pipe(Layer.provideMerge(layerAgentLink));
