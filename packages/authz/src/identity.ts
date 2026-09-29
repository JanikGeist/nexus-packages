import type { HttpRequest } from "./http-request";

/** The caller of a user-facing request, as forwarded by Traefik/oauth2-proxy. */
export interface Identity {
  /** Keycloak sub (UUID), the canonical user ID across the platform. */
  userId: string;
  email: string;
  username: string;
  /** Realm roles with the `role:` prefix stripped, e.g. `ROLE_ADMIN`. */
  roles: string[];
}

/** A request that has passed `ForwardedIdentityGuard`. */
export interface IdentifiedRequest extends HttpRequest {
  identity: Identity;
}

export function hasRole(identity: Identity, role: string): boolean {
  return identity.roles.includes(role);
}

export function isAdmin(identity: Identity): boolean {
  return hasRole(identity, "ROLE_ADMIN");
}

/**
 * Parses the X-Auth-Request-Groups header injected via oauth2-proxy. Formats seen:
 *   - JSON array:              '["ROLE_ADMIN","ROLE_USER"]'
 *   - Go fmt.Sprint of slice:  '[ROLE_ADMIN ROLE_USER]'
 *   - Comma-separated:         'ROLE_ADMIN,ROLE_USER'
 */
export function parseRolesHeader(header: string): string[] {
  const trimmed = header.trim();
  if (trimmed === "" || trimmed === "[]") return [];

  const json: unknown = (() => {
    try {
      return JSON.parse(trimmed);
    } catch {
      return null;
    }
  })();
  if (Array.isArray(json)) {
    return filterRoles((json as unknown[]).map(String));
  }

  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1);
    return filterRoles(inner.split(/[\s,]+/).map((s) => s.trim()));
  }

  return filterRoles(trimmed.split(",").map((s) => s.trim()));
}

function filterRoles(roles: string[]): string[] {
  // oauth2-proxy prefixes Keycloak realm roles with "role:" in the groups header.
  return roles
    .map((r) => (r.startsWith("role:") ? r.slice(5) : r))
    .filter((r) => r.startsWith("ROLE_"));
}
