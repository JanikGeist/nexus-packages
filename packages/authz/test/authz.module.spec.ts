import { Controller, Get, INestApplication, UseGuards } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import {
  AdminGuard,
  AuthzConfigError,
  AuthzModule,
  ForwardedIdentityGuard,
  ServiceTokenClient,
  ServiceTokenGuard,
} from "../src";

@Controller()
class ProbeController {
  @Get("user")
  @UseGuards(ForwardedIdentityGuard)
  user() {}

  @Get("admin")
  @UseGuards(AdminGuard)
  admin() {}

  @Get("internal")
  @UseGuards(ServiceTokenGuard)
  internal() {}
}

describe("AuthzModule.forRoot", () => {
  const originalEnv = process.env;

  afterEach(() => {
    process.env = originalEnv;
  });

  async function boot(): Promise<INestApplication> {
    const moduleRef = await Test.createTestingModule({
      imports: [
        AuthzModule.forRoot({
          serviceName: "nexus-todos",
          callsServices: true,
        }),
      ],
      controllers: [ProbeController],
    }).compile();
    return moduleRef.createNestApplication({ logger: false }).init();
  }

  it("provides the guards and token client from the environment", async () => {
    process.env = {
      ...originalEnv,
      OIDC_CLIENT_SECRET: "keycloak-generated-secret",
      ALLOWED_CALLERS: "nexus-plants",
      OIDC_ISSUER: "http://auth.test/realms/nexus",
      OIDC_JWKS_URL:
        "http://keycloak.test/realms/nexus/protocol/openid-connect/certs",
    };
    const app = await boot();

    expect(app.get(ForwardedIdentityGuard)).toBeInstanceOf(
      ForwardedIdentityGuard,
    );
    expect(app.get(AdminGuard)).toBeInstanceOf(AdminGuard);
    expect(app.get(ServiceTokenGuard)).toBeInstanceOf(ServiceTokenGuard);
    expect(app.get(ServiceTokenClient)).toBeInstanceOf(ServiceTokenClient);
    await app.close();
  });

  it("fails at boot when the configuration is invalid", async () => {
    process.env = {
      ...originalEnv,
      OIDC_CLIENT_SECRET: "",
      OIDC_ISSUER: "http://auth.test/realms/nexus",
      OIDC_JWKS_URL:
        "http://keycloak.test/realms/nexus/protocol/openid-connect/certs",
    };
    await expect(boot()).rejects.toThrow(AuthzConfigError);
  });

  it("fails at boot without the OIDC settings", async () => {
    process.env = {
      ...originalEnv,
      OIDC_CLIENT_SECRET: "keycloak-generated-secret",
      OIDC_TOKEN_URL: "http://keycloak.test/token",
      OIDC_ISSUER: "",
      OIDC_JWKS_URL: "",
    };
    await expect(boot()).rejects.toThrow(/OIDC_ISSUER is not set/);
  });
});
