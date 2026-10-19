const METHODS = ["get", "put", "post", "delete", "patch"] as const;

/** The part of an OpenAPI document this needs (Nest's `SwaggerModule` output fits). */
export interface OpenApiPaths {
  paths: Record<string, object>;
}

/**
 * Every operation of the document as `"<METHOD> <path>"`, e.g.
 * `"PATCH /labels/{id}"`, sorted. An ownership matrix compares its own entries
 * with this list, so a new route without an entry fails the test.
 */
export function openApiOperations(document: OpenApiPaths): string[] {
  const operations: string[] = [];
  for (const [path, item] of Object.entries(document.paths)) {
    for (const method of METHODS) {
      if ((item as Record<string, unknown>)[method] !== undefined) {
        operations.push(`${method.toUpperCase()} ${path}`);
      }
    }
  }
  return operations.sort();
}
