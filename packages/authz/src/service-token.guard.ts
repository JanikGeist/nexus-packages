import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { errors as joseErrors, jwtVerify, type JWTPayload } from "jose";
import type { HttpRequest } from "./http-request";
import type { ResolvedAuthzOptions } from "./authz-options";
import { AUTHZ_OPTIONS } from "./authz-options";
import {
  ACCESS_TOKEN_ALGORITHMS,
  ACCESS_TOKEN_CLOCK_TOLERANCE_SECONDS,
  OIDC_CONFIG,
  type OidcConfig,
} from "./oidc";

/** A request that has passed `ServiceTokenGuard`. */
export interface DelegatedRequest extends HttpRequest {
  delegation: {
    /** The calling service (the token's `azp`). */
    caller: string;
    /**
     * The user the caller acts as, when it exchanged that user's token
     * (delegation). Absent on the caller's own (client credentials) token.
     */
    userId?: string;
  };
}

/**
 * Authenticates calls from other services on /internal/* routes: a Keycloak
 * access token (RS256, the realm's keys, `iss`, `exp`, `typ=Bearer`) addressed
 * to this service alone (`aud` = its service name), whose `azp` is listed in
 * `allowedCallers`; an empty list denies everyone. Roles are ignored.
 *
 * A client credentials token carries `client_id` (= `azp`) and names no user; an
 * exchanged token names the user as `sub`.
 */
@Injectable()
export class ServiceTokenGuard implements CanActivate {
  constructor(
    @Inject(AUTHZ_OPTIONS) private readonly options: ResolvedAuthzOptions,
    @Inject(OIDC_CONFIG) private readonly oidc: OidcConfig,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<DelegatedRequest>();

    const auth = req.headers["authorization"];
    if (typeof auth !== "string" || !auth.startsWith("Bearer ")) {
      throw new UnauthorizedException("Missing bearer token");
    }

    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(auth.slice(7), this.oidc.keySet, {
        issuer: this.oidc.issuer,
        audience: this.options.serviceName,
        algorithms: ACCESS_TOKEN_ALGORITHMS,
        clockTolerance: ACCESS_TOKEN_CLOCK_TOLERANCE_SECONDS,
        requiredClaims: ["exp", "sub", "azp"],
      }));
    } catch (err) {
      throw new UnauthorizedException(
        err instanceof joseErrors.JWTExpired
          ? "Service token expired"
          : "Invalid service token",
      );
    }

    if (payload["typ"] !== "Bearer") {
      throw new UnauthorizedException("Not an access token");
    }
    // One audience per token: a token for several services could be replayed
    // by any of them to the others.
    if (Array.isArray(payload.aud) && payload.aud.length !== 1) {
      throw new UnauthorizedException("Service token has several audiences");
    }

    const caller = typeof payload["azp"] === "string" ? payload["azp"] : "";
    if (!this.options.allowedCallers.includes(caller)) {
      throw new ForbiddenException(`Caller "${caller}" is not allowed`);
    }

    const ownToken = payload["client_id"] === caller;
    req.delegation = ownToken
      ? { caller }
      : { caller, userId: payload.sub as string };
    return true;
  }
}
