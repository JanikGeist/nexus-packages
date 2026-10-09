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
  DELEGATION_TTL_SECONDS,
} from "./authz-options";

/** A request that has passed `DelegationGuard`. */
export interface DelegatedRequest extends HttpRequest {
  delegation: {
    caller: string;
    /** The user the call is made on behalf of (`sub`), if the caller sent one. */
    userId?: string;
  };
}

/**
 * Validates HMAC-SHA256 delegation JWTs on /internal/* routes. Tokens are signed
 * by other services with the shared INTERNAL_JWT_SECRET and must be addressed to
 * this service (`aud`), carry `iat` and `exp` at most 60 s apart, and come from a
 * caller listed in `allowedCallers`; an empty list denies everyone. Any other
 * claim, such as `roles`, is ignored.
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

    let payload: jwt.JwtPayload;
    try {
      const verified = jwt.verify(auth.slice(7), this.options.secret, {
        algorithms: [DELEGATION_ALGORITHM],
        issuer: this.options.issuer,
        audience: this.options.serviceName,
        clockTolerance: DELEGATION_CLOCK_TOLERANCE_SECONDS,
      });
      if (typeof verified === "string") throw new Error("Not a JSON payload");
      payload = verified;
    } catch {
      throw new UnauthorizedException("Invalid delegation token");
    }

    // jsonwebtoken only checks `exp` when it is present; a token without one
    // would never expire.
    if (
      typeof payload.exp !== "number" ||
      typeof payload.iat !== "number" ||
      payload.exp - payload.iat > DELEGATION_TTL_SECONDS
    ) {
      throw new UnauthorizedException("Invalid delegation token");
    }

    const caller =
      typeof payload["caller"] === "string" ? payload["caller"] : "";
    if (!this.options.allowedCallers.includes(caller)) {
      throw new ForbiddenException(`Caller "${caller}" is not allowed`);
    }

    req.delegation =
      typeof payload.sub === "string" && payload.sub !== ""
        ? { caller, userId: payload.sub }
        : { caller };
    return true;
  }
}
