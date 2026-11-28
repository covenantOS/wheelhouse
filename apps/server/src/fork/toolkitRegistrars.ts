import type * as McpHttpServer from "../mcp/McpHttpServer.ts";

/** McpHttpServer's registration helpers, passed in so fork toolkits never import it at runtime. */
export interface ForkToolkitRegistrars {
  readonly toolkit: typeof McpHttpServer.toolkitRegistration;
  readonly image: typeof McpHttpServer.imageToolRegistration;
}
