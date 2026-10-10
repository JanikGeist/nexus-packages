import { DynamicModule, Global, Module } from "@nestjs/common";
import type { AuthzModuleOptions } from "./authz-options";
import { AUTHZ_OPTIONS, resolveAuthzOptions } from "./authz-options";
import { AdminGuard } from "./admin.guard";
import { DelegationGuard } from "./delegation.guard";
import { DelegationTokenService } from "./delegation-token.service";
import { ForwardedIdentityGuard } from "./forwarded-identity.guard";
import { AccessTokenVerifier, OIDC_CONFIG, resolveOidcConfig } from "./oidc";

const EXPORTED = [
  AccessTokenVerifier,
  ForwardedIdentityGuard,
  AdminGuard,
  DelegationGuard,
  DelegationTokenService,
];

/**
 * Register once in the root module. Global, so every module can use the guards
 * and `DelegationTokenService` without importing it again.
 */
@Global()
@Module({})
export class AuthzModule {
  static forRoot(options: AuthzModuleOptions): DynamicModule {
    return {
      module: AuthzModule,
      providers: [
        // Resolved in a factory so validation runs when the app boots, not
        // when the module file is imported.
        {
          provide: AUTHZ_OPTIONS,
          useFactory: () => resolveAuthzOptions(options),
        },
        // Tests replace it with createTestOidc().config (./testing).
        { provide: OIDC_CONFIG, useFactory: () => resolveOidcConfig() },
        ...EXPORTED,
      ],
      exports: [AUTHZ_OPTIONS, OIDC_CONFIG, ...EXPORTED],
    };
  }
}
