import type { INestApplication } from "@nestjs/common";
import {
  ApiProperty,
  ApiPropertyOptional,
  type OpenAPIObject,
  SwaggerModule,
} from "@nestjs/swagger";

/** OpenAPI schema of an error response. Reference it from `@ApiNotFoundResponse({ type: ProblemDetailsDto })` etc. */
export class ProblemDetailsDto {
  @ApiProperty({
    example: "about:blank",
    description:
      "about:blank, or https://nexusofconstructs.de/problems/<slug> for a problem clients tell apart",
  })
  type!: string;

  @ApiProperty({ example: "Not Found" })
  title!: string;

  @ApiProperty({ example: 404 })
  status!: number;

  @ApiProperty({
    example: "Recipe not found",
    description: "Human-readable, safe to show in the UI",
  })
  detail!: string;

  @ApiPropertyOptional({ example: "/api/meals/recipes/5f0c2a8e-…" })
  instance?: string;
}

export class FieldErrorDto {
  @ApiProperty({ example: "lines[2].amount" })
  field!: string;

  @ApiProperty({ example: "amount must not be less than 0" })
  message!: string;
}

/** A 400 from validation: a Problem Details object with the invalid fields in `errors`. */
export class ValidationProblemDto extends ProblemDetailsDto {
  @ApiProperty({ type: [FieldErrorDto] })
  errors!: FieldErrorDto[];
}

/**
 * Serves the OpenAPI document at `/openapi.json` (nexus-mcp builds its tools
 * from it and the mcp-gate checks calls against it) and the Swagger UI at
 * `/docs`, but the UI only outside production: it is an extra public surface
 * with nothing in it the JSON doesn't have.
 */
export function setupOpenApi(
  app: INestApplication,
  document: OpenAPIObject,
): void {
  SwaggerModule.setup("docs", app, document, {
    jsonDocumentUrl: "openapi.json",
    ui: process.env["NODE_ENV"] !== "production",
  });
}
