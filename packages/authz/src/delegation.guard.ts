import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import * as jwt from "jsonwebtoken";
import type { HttpRequest } from "./http-request";
import type { ResolvedAuthzOptions } from "./authz-options";
import {
  AUTHZ_OPTIONS,
  DELEGATION_ALGORITHM,
  DELEGATION_CLOCK_TOLERANCE_SECONDS,
} from "./authz-options";

/** A request that has passed `DelegationGuard`. */
export interface DelegatedRequest extends HttpRequest {
  delegation: { caller: string };
}

/**
 * Validates HMAC-SHA256 delegation JWTs on /internal/* routes. Tokens are signed
 * by other services with the shared INTERNAL_JWT_SECRET; only callers listed in
 * `allowedCallers` get through, and an empty list denies everyone.
 */
@Injectable()
export class DelegationGuard implements CanActivate {
  constructor(
    @Inject(AUTHZ_OPTIONS) private readonly options: ResolvedAuthzOptions,
  ) {}

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<DelegatedRequest>();

    const auth = req.headers["authorization"];
    if (typeof auth !== "string" || !auth.startsWith("Bearer ")) {
      throw new UnauthorizedException("Missing bearer token");
    }

    let payload: jwt.JwtPayload | string;
    try {
      payload = jwt.verify(auth.slice(7), this.options.secret, {
        algorithms: [DELEGATION_ALGORITHM],
        issuer: this.options.issuer,
        clockTolerance: DELEGATION_CLOCK_TOLERANCE_SECONDS,
      });
    } catch {
      throw new UnauthorizedException("Invalid delegation token");
    }

    const caller =
      typeof payload === "object" && typeof payload["caller"] === "string"
        ? payload["caller"]
        : "";
    if (!this.options.allowedCallers.includes(caller)) {
      throw new ForbiddenException(`Caller "${caller}" is not allowed`);
    }

    req.delegation = { caller };
    return true;
  }
}
