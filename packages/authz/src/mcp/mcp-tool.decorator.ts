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
/** A public API path with `{param}` placeholders, no `..`, query or encoding. */
const PREVIEW_PATH =
  /^\/api\/[a-z][a-z0-9-]*(\/([A-Za-z0-9_-]+|\{[A-Za-z][A-Za-z0-9_]*\}))*$/;
const FIELD = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
/** Plain consequence text with exactly one `{count}`; no markup, links or other placeholders. */
const CONSEQUENCE_TEXT = /^[^{}<>]*\{count\}[^{}<>]*$/;

/**
 * What the approval page shows for a sensitive call: the real item the call
 * would affect, read with the user's own session, rather than what the AI
 * claims. `path` is the public read route (e.g. `/api/todos/{id}`); its
 * placeholders are filled from the tool's arguments of the same name.
 *
 * For a batch tool, one placeholder may name an array body field of UUIDs
 * (`/api/todos/{ids}` with `ids: string[]`): the page then reads one item per
 * element. The field needs `format: "uuid"` items and a `maxItems`.
 */
export interface McpToolPreview {
  path: string;
  /** Response field shown as the item's name, e.g. `title`. */
  title: string;
  /** Further response fields shown next to it, e.g. `["dueDate"]`. */
  details?: string[];
  /** A side effect worth knowing before approving, e.g. how many plan entries change. */
  consequence?: McpToolConsequence;
}

/**
 * What else the call changes, as a count read from the service: `path` is a
 * public GET route that is itself an `@McpTool` (the mcp-gate lets only tools
 * through), with the same placeholders as the preview; `count` names the
 * numeric response field; `text` is shown with `{count}` filled in, only when
 * the count is above 0. E.g. `{ path: "/api/meals/recipes/{id}/plan-usage",
 * count: "entries", text: "{count} plan entries become one-off items" }`.
 */
export interface McpToolConsequence {
  path: string;
  count: string;
  text: string;
}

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
  /** Asks the user before every call (approval flow). Needs `preview`. */
  sensitive?: boolean;
  /** For sensitive tools: what the approval page reads to show the real item. */
  preview?: McpToolPreview;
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
  preview?: McpToolPreview;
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
  if (options.sensitive && !options.preview) {
    problems.push("a sensitive tool needs a preview of what it affects");
  }
  if (options.preview) {
    const { path, title, details = [] } = options.preview;
    if (!PREVIEW_PATH.test(path)) {
      problems.push(`preview path "${path}" must look like /api/<service>/...`);
    }
    for (const field of [title, ...details]) {
      if (!FIELD.test(field))
        problems.push(`preview field "${field}" is invalid`);
    }
    const consequence = options.preview.consequence;
    if (consequence) {
      if (!PREVIEW_PATH.test(consequence.path)) {
        problems.push(
          `consequence path "${consequence.path}" must look like /api/<service>/...`,
        );
      }
      if (!FIELD.test(consequence.count)) {
        problems.push(`consequence count "${consequence.count}" is invalid`);
      }
      if (
        consequence.text.length > 120 ||
        !CONSEQUENCE_TEXT.test(consequence.text)
      ) {
        problems.push(
          "consequence text must be plain, at most 120 characters, with one {count}",
        );
      }
    }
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
    ...(options.preview
      ? {
          preview: {
            path: options.preview.path,
            title: options.preview.title,
            ...(options.preview.details?.length
              ? { details: [...options.preview.details] }
              : {}),
            ...(options.preview.consequence
              ? { consequence: { ...options.preview.consequence } }
              : {}),
          },
        }
      : {}),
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
