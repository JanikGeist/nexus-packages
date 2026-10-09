import { Inject, Injectable } from "@nestjs/common";
import * as jwt from "jsonwebtoken";
import type { ResolvedAuthzOptions } from "./authz-options";
import {
  AUTHZ_OPTIONS,
  DELEGATION_ALGORITHM,
  DELEGATION_TTL_SECONDS,
} from "./authz-options";

export interface DelegationSignOptions {
  /**
   * The user this call is made on behalf of (Keycloak sub), sent as `sub`.
   * Receivers read it from the token rather than trusting a body field.
   */
  userId?: string;
}

/** Signs delegation JWTs identifying this service to other services. */
@Injectable()
export class DelegationTokenService {
  constructor(
    @Inject(AUTHZ_OPTIONS) private readonly options: ResolvedAuthzOptions,
  ) {}

  /**
   * A fresh token valid for 60 seconds, only for `audience` (the receiving
   * service's name, e.g. `nexus-sharing`), with `caller` = this service.
   */
  sign(audience: string, { userId }: DelegationSignOptions = {}): string {
    return jwt.sign({ caller: this.options.serviceName }, this.options.secret, {
      algorithm: DELEGATION_ALGORITHM,
      issuer: this.options.issuer,
      audience,
      expiresIn: DELEGATION_TTL_SECONDS,
      ...(userId ? { subject: userId } : {}),
    });
  }

  /** `{ authorization: "Bearer <token>" }`, ready to spread into fetch headers. */
  authHeader(
    audience: string,
    options: DelegationSignOptions = {},
  ): { authorization: string } {
    return { authorization: `Bearer ${this.sign(audience, options)}` };
  }
}
