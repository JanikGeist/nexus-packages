/**
 * The slice of an HTTP request the guards read. Kept structural so the public
 * types don't force consumers to install `@types/express`.
 */
export interface HttpRequest {
  headers: Record<string, string | string[] | undefined>;
}
