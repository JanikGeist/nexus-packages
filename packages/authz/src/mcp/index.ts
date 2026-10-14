// `@nexusofconstructs/authz/mcp`: opting service routes in as MCP tools for
// nexus-mcp. A separate entry point because it needs @nestjs/swagger.
export {
  MCP_READ_SCOPE,
  MCP_TOOL_EXTENSION,
  MCP_TOOL_METADATA,
  McpTool,
} from "./mcp-tool.decorator";
export type {
  McpToolConsequence,
  McpToolExtension,
  McpToolOptions,
  McpToolPreview,
} from "./mcp-tool.decorator";
export { checkMcpToolGuards, checkMcpToolsInDocument } from "./check-mcp-tools";
export type { OpenApiDocumentLike } from "./check-mcp-tools";
