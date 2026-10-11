import { DynamicModule, Global, Module } from "@nestjs/common";
import type { AuthzModuleOptions } from "./authz-options";
import { AUTHZ_OPTIONS, resolveAuthzOptions } from "./authz-options";
import { AdminGuard } from "./admin.guard";
import { DelegatedIdentityGuard } from "./delegated-identity.guard";
import { ForwardedIdentityGuard } from "./forwarded-identity.guard";
import { AccessTokenVerifier, OIDC_CONFIG, resolveOidcConfig } from "./oidc";
import { ServiceTokenClient } from "./service-token.client";
import { ServiceTokenGuard } from "./service-token.guard";

const EXPORTED = [
  AccessTokenVerifier,
  ForwardedIdentityGuard,
  DelegatedIdentityGuard,
  AdminGuard,
  ServiceTokenGuard,
  ServiceTokenClient,
];

/**
 * Register once in the root module. Global, so every module can use the guards
 * and `ServiceTokenClient` without importing it again.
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
