import { Controller, Get, INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request = require("supertest");
import { UuidParam } from "../src";

@Controller("things")
class ThingsController {
  @Get(":id")
  get(@UuidParam("id") id: string) {
    return { id };
  }
}

describe("UuidParam", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ThingsController],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
  });

  afterAll(() => app.close());

  it.each([
    "3f6c1e2a-8b1d-4c3e-9f00-0a1b2c3d4e5f",
    "11111111-1111-1111-1111-111111111111",
    "3F6C1E2A-8B1D-4C3E-9F00-0A1B2C3D4E5F",
  ])("passes %s through", async (id) => {
    await request(app.getHttpServer()).get(`/things/${id}`).expect(200, { id });
  });

  it.each(["health", "not-a-uuid", "3f6c1e2a-8b1d-4c3e-9f00-0a1b2c3d4e5", "1"])(
    "answers %s with a 404",
    async (id) => {
      await request(app.getHttpServer()).get(`/things/${id}`).expect(404);
    },
  );
});
