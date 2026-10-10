import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from "@nestjs/common";
import type { IdentifiedRequest } from "./identity";
import { isAdmin } from "./identity";
import { ForwardedIdentityGuard } from "./forwarded-identity.guard";

/** Resolves the forwarded identity and requires ROLE_ADMIN. */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly identityGuard: ForwardedIdentityGuard) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    await this.identityGuard.canActivate(ctx);

    const req = ctx.switchToHttp().getRequest<IdentifiedRequest>();
    if (!isAdmin(req.identity)) {
      throw new ForbiddenException("ROLE_ADMIN required");
    }

    return true;
  }
}
