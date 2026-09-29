import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import type { IdentifiedRequest } from "./identity";
import { parseRolesHeader } from "./identity";

/**
 * Reads the X-Auth-Request-* headers injected by Traefik forwardAuth (oauth2-proxy)
 * and attaches the parsed identity to the request as `req.identity`.
 *
 * The headers are trusted as-is: this is only safe behind a proxy that strips
 * client-supplied X-Auth-Request-* headers on every route.
 */
@Injectable()
export class ForwardedIdentityGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<IdentifiedRequest>();

    const userId = req.headers["x-auth-request-user"];
    if (!userId || typeof userId !== "string") {
      throw new UnauthorizedException("Missing identity headers");
    }

    req.identity = {
      userId,
      email: stringHeader(req, "x-auth-request-email"),
      username: stringHeader(req, "x-auth-request-preferred-username"),
      roles: parseRolesHeader(stringHeader(req, "x-auth-request-groups")),
    };

    return true;
  }
}

function stringHeader(req: IdentifiedRequest, name: string): string {
  const value = req.headers[name];
  return typeof value === "string" ? value : "";
}
