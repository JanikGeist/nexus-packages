import type { Type } from "@nestjs/common";
import { GUARDS_METADATA } from "@nestjs/common/constants";
import {
  MCP_READ_SCOPE,
  MCP_TOOL_EXTENSION,
  MCP_TOOL_METADATA,
  type McpToolExtension,
} from "./mcp-tool.decorator";

const METHODS = [
  "get",
  "put",
  "post",
  "delete",
  "patch",
  "options",
  "head",
  "trace",
] as const;
/** Guards that mark a route as not meant for an end user's own data. */
const FORBIDDEN_GUARDS = new Set(["AdminGuard", "ServiceTokenGuard"]);

/** Minimal OpenAPI 3 shape the check needs (keeps @nestjs/swagger types out of the signature). */
interface OpenApiParameter {
  name: string;
  in: string;
  schema?: { format?: string; pattern?: string; enum?: unknown[] };
  $ref?: string;
}
interface OpenApiSchema {
  $ref?: string;
  type?: string;
  format?: string;
  maxItems?: number;
  items?: OpenApiSchema;
  properties?: Record<string, OpenApiSchema>;
}
interface OpenApiOperation {
  parameters?: OpenApiParameter[];
  requestBody?: { content?: Record<string, { schema?: OpenApiSchema }> };
  [MCP_TOOL_EXTENSION]?: McpToolExtension;
}
export interface OpenApiDocumentLike {
  components?: { schemas?: Record<string, OpenApiSchema> };
  paths: Record<
    string,
    Partial<Record<(typeof METHODS)[number], OpenApiOperation>> & {
      parameters?: OpenApiParameter[];
    }
  >;
}

/**
 * Checks every `@McpTool` operation of a service's OpenAPI document and returns
 * the problems (empty = fine). Call it from a service test with the document
 * `SwaggerModule.createDocument` builds, so CI fails on:
 * - tools on `/admin` or `/internal` paths
 * - path parameters without `format`, `pattern` or `enum` (nexus-mcp builds
 *   the path from model input; Swagger drops route regex constraints)
 * - non-GET tools without their own scope, or with `nexus:read`
 * - duplicate tool names
 */
export function checkMcpToolsInDocument(
  document: OpenApiDocumentLike,
): string[] {
  const problems: string[] = [];
  const names = new Map<string, string>();

  for (const [path, item] of Object.entries(document.paths ?? {})) {
    for (const method of METHODS) {
      const operation = item[method];
      const tool = operation?.[MCP_TOOL_EXTENSION];
      if (!operation || !tool) continue;
      const where = `${method.toUpperCase()} ${path} (${tool.name})`;

      if (/(^|\/)(admin|internal)(\/|$)/i.test(path)) {
        problems.push(
          `${where}: admin and internal routes must not be MCP tools`,
        );
      }

      const params = [
        ...(item.parameters ?? []),
        ...(operation.parameters ?? []),
      ];
      for (const placeholder of path.matchAll(/\{([^}]+)\}/g)) {
        const name = placeholder[1];
        const param = params.find((p) => p.in === "path" && p.name === name);
        const schema = param?.schema;
        if (
          !schema ||
          !(schema.format || schema.pattern || schema.enum?.length)
        ) {
          problems.push(
            `${where}: path parameter "${name}" needs a format, pattern or enum (e.g. @ApiParam({ name: "${name}", format: "uuid" }))`,
          );
        }
      }

      // The approval page fills the preview path from the tool's arguments:
      // path parameters, or one array body field of ids (one read per id).
      let listPlaceholders = 0;
      for (const placeholder of (tool.preview?.path ?? "").matchAll(
        /\{([^}]+)\}/g,
      )) {
        const name = placeholder[1] ?? "";
        if (params.some((p) => p.in === "path" && p.name === name)) continue;
        const field = bodyField(document, operation, name);
        if (!field) {
          problems.push(
            `${where}: preview placeholder "${name}" is not a path parameter or body field of the tool`,
          );
        } else if (
          field.type !== "array" ||
          resolve(document, field.items)?.format !== "uuid" ||
          field.maxItems === undefined
        ) {
          problems.push(
            `${where}: preview placeholder "${name}" must be an array of uuid strings with maxItems`,
          );
        } else {
          listPlaceholders += 1;
        }
      }
      if (listPlaceholders > 1) {
        problems.push(`${where}: a preview may list only one array field`);
      }
      // The consequence is read once per call, so only path parameters fill it.
      for (const placeholder of (
        tool.preview?.consequence?.path ?? ""
      ).matchAll(/\{([^}]+)\}/g)) {
        const name = placeholder[1] ?? "";
        if (!params.some((p) => p.in === "path" && p.name === name)) {
          problems.push(
            `${where}: consequence placeholder "${name}" is not a path parameter of the tool`,
          );
        }
      }

      if (
        method !== "get" &&
        (tool.scope === undefined || tool.scope === MCP_READ_SCOPE)
      ) {
        problems.push(
          `${where}: a ${method.toUpperCase()} tool needs its own scope, not ${MCP_READ_SCOPE}`,
        );
      }

      const seen = names.get(tool.name);
      if (seen)
        problems.push(
          `${where}: tool name "${tool.name}" is already used by ${seen}`,
        );
      else names.set(tool.name, `${method.toUpperCase()} ${path}`);
    }
  }
  return problems;
}

/**
 * Checks the controllers' guards: an `@McpTool` handler must not sit behind
 * `AdminGuard` or `ServiceTokenGuard` (class or method level). Returns the problems.
 */
export function checkMcpToolGuards(controllers: Type[]): string[] {
  const problems: string[] = [];
  for (const controller of controllers) {
    const classGuards = guardNames(controller);
    for (const key of Object.getOwnPropertyNames(controller.prototype)) {
      const handler = (controller.prototype as Record<string, unknown>)[key];
      if (typeof handler !== "function") continue;
      const tool = Reflect.getMetadata(MCP_TOOL_METADATA, handler) as
        McpToolExtension | undefined;
      if (!tool) continue;
      const forbidden = [...classGuards, ...guardNames(handler)].filter((g) =>
        FORBIDDEN_GUARDS.has(g),
      );
      if (forbidden.length > 0) {
        problems.push(
          `${controller.name}.${key} (${tool.name}): MCP tools must not use ${forbidden.join(", ")}`,
        );
      }
    }
  }
  return problems;
}

function resolve(
  document: OpenApiDocumentLike,
  schema: OpenApiSchema | undefined,
): OpenApiSchema | undefined {
  const ref = schema?.$ref?.match(/^#\/components\/schemas\/(.+)$/)?.[1];
  return ref ? document.components?.schemas?.[ref] : schema;
}

function bodyField(
  document: OpenApiDocumentLike,
  operation: OpenApiOperation,
  name: string,
): OpenApiSchema | undefined {
  const body = resolve(
    document,
    operation.requestBody?.content?.["application/json"]?.schema,
  );
  return resolve(document, body?.properties?.[name]);
}

function guardNames(target: object): string[] {
  const guards = (Reflect.getMetadata(GUARDS_METADATA, target) ??
    []) as unknown[];
  return guards.map((g) =>
    typeof g === "function" ? g.name : (g as object).constructor.name,
  );
}
