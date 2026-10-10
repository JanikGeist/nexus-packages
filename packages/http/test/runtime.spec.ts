import "reflect-metadata";
import {
  Controller,
  Get,
  Injectable,
  type INestApplication,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import request = require("supertest");
import { applyRuntimeDefaults } from "../src";
import { setupOpenApi } from "../src/swagger";

@Injectable()
class ShutdownProbe implements OnApplicationShutdown {
  static signals: (string | undefined)[] = [];

  onApplicationShutdown(signal?: string): void {
    ShutdownProbe.signals.push(signal);
  }
}

@Controller("ping")
class PingController {
  @Get()
  ping(): { ok: boolean } {
    return { ok: true };
  }
}

async function createApp(
  configure: (app: INestApplication) => void,
): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
    controllers: [PingController],
    providers: [ShutdownProbe],
  }).compile();
  const app = moduleRef.createNestApplication();
  configure(app);
  await app.init();
  return app;
}

describe("applyRuntimeDefaults", () => {
  let app: INestApplication;

  afterEach(async () => {
    await app.close();
  });

  it("drops the X-Powered-By header", async () => {
    app = await createApp(applyRuntimeDefaults);

    const res = await request(app.getHttpServer()).get("/ping").expect(200);

    expect(res.headers["x-powered-by"]).toBeUndefined();
  });

  it("runs the shutdown hooks on SIGTERM", async () => {
    ShutdownProbe.signals = [];
    app = await createApp(applyRuntimeDefaults);
    // Keep the test process alive: Nest re-sends the signal after the hooks ran.
    // A real signal passes its name to the listeners, so the emit does too.
    const kill = jest.spyOn(process, "kill").mockImplementation(() => true);

    process.emit("SIGTERM", "SIGTERM");
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(ShutdownProbe.signals).toEqual(["SIGTERM"]);
    expect(kill).toHaveBeenCalledWith(process.pid, "SIGTERM");
    kill.mockRestore();
  });

  it("leaves signals alone without it", async () => {
    ShutdownProbe.signals = [];
    app = await createApp(() => undefined);
    const listeners = process.listenerCount("SIGTERM");

    expect(listeners).toBe(0);
  });
});

describe("setupOpenApi", () => {
  const previousNodeEnv = process.env["NODE_ENV"];
  let app: INestApplication;

  afterEach(async () => {
    process.env["NODE_ENV"] = previousNodeEnv;
    await app.close();
  });

  function withOpenApi(nodeEnv: string): Promise<INestApplication> {
    process.env["NODE_ENV"] = nodeEnv;
    return createApp((a) => {
      const document = SwaggerModule.createDocument(
        a,
        new DocumentBuilder().setTitle("test").build(),
      );
      setupOpenApi(a, document);
    });
  }

  it("serves the JSON and the UI outside production", async () => {
    app = await withOpenApi("development");

    const json = await request(app.getHttpServer())
      .get("/openapi.json")
      .expect(200);
    expect(json.body.paths["/ping"]).toBeDefined();
    await request(app.getHttpServer()).get("/docs").expect(200);
  });

  it("serves only the JSON in production", async () => {
    app = await withOpenApi("production");

    await request(app.getHttpServer()).get("/openapi.json").expect(200);
    await request(app.getHttpServer()).get("/docs").expect(404);
  });
});
