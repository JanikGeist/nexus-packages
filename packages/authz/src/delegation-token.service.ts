import { Inject, Injectable } from "@nestjs/common";
import * as jwt from "jsonwebtoken";
import type { ResolvedAuthzOptions } from "./authz-options";
import {
  AUTHZ_OPTIONS,
  DELEGATION_ALGORITHM,
  DELEGATION_TTL_SECONDS,
} from "./authz-options";

/** Signs delegation JWTs identifying this service to other services. */
@Injectable()
export class DelegationTokenService {
  constructor(
    @Inject(AUTHZ_OPTIONS) private readonly options: ResolvedAuthzOptions,
  ) {}

  /** A fresh token with `caller` = this service, valid for 60 seconds. */
  sign(): string {
    return jwt.sign({ caller: this.options.serviceName }, this.options.secret, {
      algorithm: DELEGATION_ALGORITHM,
      issuer: this.options.issuer,
      expiresIn: DELEGATION_TTL_SECONDS,
    });
  }

  /** `{ authorization: "Bearer <token>" }`, ready to spread into fetch headers. */
  authHeader(): { authorization: string } {
    return { authorization: `Bearer ${this.sign()}` };
  }
}
