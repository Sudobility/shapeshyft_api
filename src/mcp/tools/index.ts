/**
 * @fileoverview Tools for the routes only ShapeShyft has
 * @description The routes shared with ShapeRouter get their tools from
 * `createServiceMcpTools` in @sudobility/shapeshyft_service. These cover
 * `src/routes/*` here, plus the documentation tool.
 */

import type { ToolSpec } from "@sudobility/mcp_service";
import { docsTools } from "./docs";
import { keyTools } from "./keys";
import { providerSyncTools } from "./provider-sync";
import { siteLlmKeyTools } from "./site-llm-keys";

export { endpointBindingInput } from "./endpoint-binding";

export const localTools: ToolSpec[] = [
  ...docsTools,
  ...keyTools,
  ...siteLlmKeyTools,
  ...providerSyncTools,
];
