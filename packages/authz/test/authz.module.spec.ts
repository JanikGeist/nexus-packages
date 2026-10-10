import { Controller, Get, INestApplication, UseGuards } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import {
  AdminGuard,
  AuthzConfigError,
  AuthzModule,
  DelegationGuard,
  DelegationTokenService,
  ForwardedIdentityGuard,
} from "../src";
import { ISSUER, SECRET } from "./helpers";

@Controller()
class ProbeController {
  @Get("user")
  @UseGuards(ForwardedIdentityGuard)
  user() {}

  @Get("admin")
  @UseGuards(AdminGuard)
  admin() {}

  @Get("internal")
  @UseGuards(DelegationGuard)
  internal() {}
}

describe("AuthzModule.forRoot", () => {
  const originalEnv = process.env;

  afterEach(() => {
    process.env = originalEnv;
  });

  async function boot(): Promise<INestApplication> {
    const moduleRef = await Test.createTestingModule({
      imports: [AuthzModule.forRoot({ serviceName: "nexus-todos" })],
      controllers: [ProbeController],
    }).compile();
    return moduleRef.createNestApplication({ logger: false }).init();
  }

  it("provides the guards and token service from the environment", async () => {
    process.env = {
      ...originalEnv,
      INTERNAL_JWT_SECRET: SECRET,
      INTERNAL_JWT_ISSUER: ISSUER,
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
    expect(app.get(DelegationGuard)).toBeInstanceOf(DelegationGuard);
    expect(app.get(DelegationTokenService).sign("nexus-user")).toEqual(
      expect.any(String),
    );
    await app.close();
  });

  it("fails at boot when the configuration is invalid", async () => {
    process.env = {
      ...originalEnv,
      INTERNAL_JWT_SECRET: "",
      INTERNAL_JWT_ISSUER: "",
    };
    await expect(boot()).rejects.toThrow(AuthzConfigError);
  });

  it("fails at boot without the OIDC settings", async () => {
    process.env = {
      ...originalEnv,
      INTERNAL_JWT_SECRET: SECRET,
      INTERNAL_JWT_ISSUER: ISSUER,
      OIDC_ISSUER: "",
      OIDC_JWKS_URL: "",
    };
    await expect(boot()).rejects.toThrow(/OIDC_ISSUER is not set/);
  });
});
