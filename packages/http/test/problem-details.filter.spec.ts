import "reflect-metadata";
import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  INestApplication,
  Logger,
  NotFoundException,
  Post,
  Res,
  ServiceUnavailableException,
  ValidationPipe,
} from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Type } from "class-transformer";
import {
  IsInt,
  IsNotEmpty,
  IsString,
  Min,
  ValidateNested,
} from "class-validator";
import request = require("supertest");
import {
  PROBLEM_JSON,
  ProblemDetailsFilter,
  ProblemException,
  problemType,
  problemValidationExceptionFactory,
} from "../src";

class LineDto {
  @IsInt()
  @Min(0)
  amount!: number;
}

class RecipeDto {
  @IsString()
  @IsNotEmpty()
  title!: string;

  @ValidateNested({ each: true })
  @Type(() => LineDto)
  lines!: LineDto[];
}

class PrismaClientKnownRequestError extends Error {
  override name = "PrismaClientKnownRequestError";
  constructor(readonly code: string) {
    super(`Invalid prisma call: SELECT secret FROM users (${code})`);
  }
}

@Controller()
class TestController {
  @Get("missing")
  missing(): never {
    throw new NotFoundException("Recipe not found");
  }

  @Get("forbidden")
  forbidden(): never {
    throw new ForbiddenException();
  }

  @Get("typed")
  typed(): never {
    throw new ProblemException({
      status: 409,
      type: problemType("ingredient-in-use"),
      title: "Ingredient in use",
      detail: "Remove it from 3 recipes first",
      extensions: { recipeCount: 3 },
    });
  }

  @Get("crash")
  crash(): never {
    throw new Error("connect ECONNREFUSED 10.0.0.5:3306");
  }

  @Get("unavailable")
  unavailable(): never {
    throw new ServiceUnavailableException(
      "nexus-sharing at http://10.0.0.7 down",
    );
  }

  @Get("prisma-missing")
  prismaMissing(): never {
    throw new PrismaClientKnownRequestError("P2025");
  }

  @Get("prisma-duplicate")
  prismaDuplicate(): never {
    throw new PrismaClientKnownRequestError("P2002");
  }

  @Get("stream")
  stream(@Res() res: { write(chunk: string): void }): void {
    res.write("partial");
    throw new Error("stream broke");
  }

  @Post("recipes")
  create(@Body() body: RecipeDto): RecipeDto {
    return body;
  }
}

describe("ProblemDetailsFilter", () => {
  let app: INestApplication;

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const moduleRef = await Test.createTestingModule({
      controllers: [TestController],
    }).compile();
    const nest = moduleRef.createNestApplication<NestExpressApplication>();
    nest.useBodyParser("json", { limit: "1kb" });
    nest.useGlobalFilters(new ProblemDetailsFilter());
    nest.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
        exceptionFactory: problemValidationExceptionFactory,
      }),
    );
    await nest.init();
    app = nest;
  });

  afterAll(async () => {
    await app.close();
    jest.restoreAllMocks();
  });

  function expectProblemJson(res: request.Response): void {
    expect(res.headers["content-type"]).toBe(`${PROBLEM_JSON}; charset=utf-8`);
  }

  it("turns a Nest exception's message into detail", async () => {
    const res = await request(app.getHttpServer()).get("/missing?x=1");

    expect(res.status).toBe(404);
    expectProblemJson(res);
    expect(res.body).toEqual({
      type: "about:blank",
      title: "Not Found",
      status: 404,
      detail: "Recipe not found",
      instance: "/missing",
    });
  });

  it("falls back to the status phrase when there is no message", async () => {
    const res = await request(app.getHttpServer()).get("/forbidden");

    expect(res.status).toBe(403);
    expect(res.body.detail).toBe("Forbidden");
  });

  it("prefixes instance with the path Traefik stripped", async () => {
    const res = await request(app.getHttpServer())
      .get("/missing")
      .set("X-Forwarded-Prefix", "/api/meals");

    expect(res.body.instance).toBe("/api/meals/missing");
  });

  it("keeps a ProblemException's type, title and extensions", async () => {
    const res = await request(app.getHttpServer()).get("/typed");

    expect(res.status).toBe(409);
    expectProblemJson(res);
    expect(res.body).toEqual({
      type: "https://nexusofconstructs.de/problems/ingredient-in-use",
      title: "Ingredient in use",
      status: 409,
      detail: "Remove it from 3 recipes first",
      recipeCount: 3,
      instance: "/typed",
    });
  });

  it("hides the details of an unexpected error", async () => {
    const res = await request(app.getHttpServer()).get("/crash");

    expect(res.status).toBe(500);
    expectProblemJson(res);
    expect(res.body.title).toBe("Internal Server Error");
    expect(JSON.stringify(res.body)).not.toContain("ECONNREFUSED");
  });

  it("hides the message of a deliberate 5xx too", async () => {
    const res = await request(app.getHttpServer()).get("/unavailable");

    expect(res.status).toBe(503);
    expect(res.body.detail).toBe(
      "The service is temporarily unavailable. Please try again.",
    );
  });

  it("maps Prisma's record-not-found to 404 and unique violations to 409", async () => {
    const missing = await request(app.getHttpServer()).get("/prisma-missing");
    const duplicate = await request(app.getHttpServer()).get(
      "/prisma-duplicate",
    );

    expect(missing.status).toBe(404);
    expect(duplicate.status).toBe(409);
    expect(JSON.stringify(missing.body)).not.toContain("SELECT");
  });

  it("lists every invalid field, nested ones with their path", async () => {
    const res = await request(app.getHttpServer())
      .post("/recipes")
      .send({ title: "", lines: [{ amount: 1 }, { amount: -1 }], extra: 1 });

    expect(res.status).toBe(400);
    expectProblemJson(res);
    expect(res.body.title).toBe("Bad Request");
    expect(res.body.detail).toBe("3 fields are invalid");
    expect(res.body.errors).toEqual(
      expect.arrayContaining([
        { field: "title", message: "title should not be empty" },
        { field: "lines[1].amount", message: "amount must not be less than 0" },
        { field: "extra", message: "property extra should not exist" },
      ]),
    );
  });

  it("uses a single field's message as detail", async () => {
    const res = await request(app.getHttpServer())
      .post("/recipes")
      .send({ title: "", lines: [] });

    expect(res.body.detail).toBe("title should not be empty");
  });

  it("answers malformed JSON with a 400 problem", async () => {
    const res = await request(app.getHttpServer())
      .post("/recipes")
      .set("Content-Type", "application/json")
      .send("{ not json");

    expect(res.status).toBe(400);
    expectProblemJson(res);
    // Nest maps body-parser's SyntaxError to a BadRequestException with its message.
    expect(res.body.detail).toMatch(/JSON/);
  });

  it("answers an oversized body with a 413 problem", async () => {
    const res = await request(app.getHttpServer())
      .post("/recipes")
      .send({ title: "x".repeat(2000), lines: [] });

    expect(res.status).toBe(413);
    expectProblemJson(res);
    expect(res.body.title).toBe("Payload Too Large");
  });

  it("answers an unknown route with a 404 problem", async () => {
    const res = await request(app.getHttpServer()).get("/nope");

    expect(res.status).toBe(404);
    expectProblemJson(res);
    expect(res.body.detail).toBe("Cannot GET /nope");
  });

  it("ends a stream that already started instead of writing a body", async () => {
    const res = await request(app.getHttpServer()).get("/stream");

    expect(res.status).toBe(200);
    expect(res.text).toBe("partial");
  });
});
