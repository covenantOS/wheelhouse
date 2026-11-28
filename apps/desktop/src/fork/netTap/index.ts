import * as Layer from "effect/Layer";

import { layerAgentLink } from "../browser/agents/AgentLeaseRegistry.ts";
import { layer as netTap } from "./NetTap.ts";

export const layer = netTap.pipe(Layer.provideMerge(layerAgentLink));
