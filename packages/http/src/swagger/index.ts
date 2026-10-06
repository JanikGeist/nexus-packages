import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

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
