import { SetMetadata, applyDecorators } from "@nestjs/common";
import { ApiExtension } from "@nestjs/swagger";

/** OpenAPI extension nexus-mcp reads to turn an operation into an MCP tool. */
export const MCP_TOOL_EXTENSION = "x-mcp";
/** Reflect metadata key on the handler, used by {@link checkMcpToolGuards}. */
export const MCP_TOOL_METADATA = "nexus:mcp-tool";
/** The scope every connected AI client has; only GET operations may resolve to it. */
export const MCP_READ_SCOPE = "nexus:read";

const NAME = /^[a-z][a-z0-9_]{0,47}$/;
const SCOPE = /^[a-z][a-z0-9_-]*:[a-z][a-z0-9_-]*$/;

export interface McpToolOptions {
  /**
   * Tool name within the service, e.g. `list` → `todos.list` in nexus-mcp.
   * Lowercase letters, digits and `_`, at most 48 characters.
   */
  name: string;
  /** What the tool does, written for the AI client. Required: it is all the model sees. */
  description: string;
  /**
   * OAuth scope the tool needs. GET operations default to `nexus:read`; any
   * other method must name its own `<service>:<action>` scope, never `nexus:read`.
   */
  scope?: string;
  /** Asks the user before every call (approval flow, TKT-76). */
  sensitive?: boolean;
  /**
   * MCP tool annotation hints for the client, never a control. nexus-mcp
   * derives them from the method when absent (POST additive and not
   * idempotent; PUT, PATCH and DELETE destructive and idempotent). Set them
   * when a route differs, e.g. a POST that overwrites state.
   */
  destructiveHint?: boolean;
  idempotentHint?: boolean;
}

/** The `x-mcp` extension as it appears in the service's OpenAPI document. */
export interface McpToolExtension {
  name: string;
  description: string;
  scope?: string;
  sensitive?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
}

/**
 * Opts a route in as an MCP tool for AI clients (nexus-mcp). Only routes that
 * act on the caller's own data qualify: never admin or internal routes. Every
 * path parameter needs a `format` or `pattern` (`@ApiParam({ name: 'id', format: 'uuid' })`),
 * because nexus-mcp builds the request path from the model's input.
 * `checkMcpToolsInDocument` and `checkMcpToolGuards` enforce this in the
 * service's tests.
 */
export function McpTool(options: McpToolOptions): MethodDecorator {
  const problems: string[] = [];
  if (!NAME.test(options.name))
    problems.push(`name "${options.name}" must match ${NAME}`);
  if (!options.description?.trim()) problems.push("description is required");
  if (options.scope !== undefined && !SCOPE.test(options.scope)) {
    problems.push(`scope "${options.scope}" must look like <service>:<action>`);
  }
  if (problems.length > 0) {
    throw new Error(
      `@McpTool(${JSON.stringify(options.name)}): ${problems.join("; ")}`,
    );
  }

  const extension: McpToolExtension = {
    name: options.name,
    description: options.description.trim(),
    ...(options.scope !== undefined ? { scope: options.scope } : {}),
    ...(options.sensitive ? { sensitive: true } : {}),
    ...(options.destructiveHint !== undefined
      ? { destructiveHint: options.destructiveHint }
      : {}),
    ...(options.idempotentHint !== undefined
      ? { idempotentHint: options.idempotentHint }
      : {}),
  };
  return applyDecorators(
    SetMetadata(MCP_TOOL_METADATA, extension),
    ApiExtension(MCP_TOOL_EXTENSION, extension),
  );
}
