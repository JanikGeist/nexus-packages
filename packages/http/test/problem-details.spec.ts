import { BadRequestException } from "@nestjs/common";
import type { ValidationError } from "class-validator";
import {
  ProblemException,
  flattenValidationErrors,
  problemFromException,
  problemType,
  problemValidationExceptionFactory,
} from "../src";

describe("problemType", () => {
  it("builds the platform's type URI", () => {
    expect(problemType("ingredient-in-use")).toBe(
      "https://nexusofconstructs.de/problems/ingredient-in-use",
    );
  });

  it("rejects slugs that aren't lower-kebab-case", () => {
    expect(() => problemType("IngredientInUse")).toThrow();
    expect(() => problemType("in use")).toThrow();
  });
});

describe("ProblemException", () => {
  it("defaults to about:blank with the status phrase as title", () => {
    const e = new ProblemException({ status: 404, detail: "Todo not found" });

    expect(e.getStatus()).toBe(404);
    expect(e.problem).toEqual({
      type: "about:blank",
      title: "Not Found",
      status: 404,
      detail: "Todo not found",
    });
  });

  it("needs a title when it has its own type", () => {
    expect(
      () =>
        new ProblemException({
          status: 409,
          type: problemType("ingredient-in-use"),
          detail: "x",
        }),
    ).toThrow(/needs a title/);
  });

  it("refuses extensions that shadow standard members", () => {
    expect(
      () =>
        new ProblemException({
          status: 400,
          detail: "x",
          extensions: { status: 200 },
        }),
    ).toThrow(/standard member/);
  });
});

describe("problemFromException", () => {
  it("joins the message list of Nest's default validation factory", () => {
    const problem = problemFromException(
      new BadRequestException(["title should not be empty", "x is bad"]),
    );

    expect(problem).toEqual({
      type: "about:blank",
      title: "Bad Request",
      status: 400,
      detail: "title should not be empty; x is bad",
    });
  });

  it("treats a thrown non-Error as a 500", () => {
    expect(problemFromException("boom").status).toBe(500);
  });

  it("ignores other Prisma error codes", () => {
    const error = Object.assign(new Error("timeout"), {
      name: "PrismaClientKnownRequestError",
      code: "P1008",
    });
    expect(problemFromException(error).status).toBe(500);
  });
});

describe("validation errors", () => {
  const error = (
    property: string,
    constraints?: Record<string, string>,
    children: ValidationError[] = [],
  ): ValidationError => ({ property, constraints, children });

  it("flattens nested and array children into paths", () => {
    const errors = [
      error("title", { isNotEmpty: "title should not be empty" }),
      error("lines", undefined, [
        error("2", undefined, [
          error("amount", { min: "amount must not be less than 0" }),
        ]),
      ]),
      error("meta", undefined, [
        error("source", { isUrl: "source must be a URL address" }),
      ]),
    ];

    expect(flattenValidationErrors(errors)).toEqual([
      { field: "title", message: "title should not be empty" },
      { field: "lines[2].amount", message: "amount must not be less than 0" },
      { field: "meta.source", message: "source must be a URL address" },
    ]);
  });

  it("counts several messages on one field as problems with that field", () => {
    const e = problemValidationExceptionFactory([
      error("title", {
        isString: "title must be a string",
        isNotEmpty: "title should not be empty",
      }),
    ]);

    expect(e.problem.detail).toBe("2 problems with title");
    expect(e.problem["errors"]).toHaveLength(2);
  });
});
