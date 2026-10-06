import type { ValidationError } from "class-validator";
import type { FieldError } from "./problem-details";
import { ProblemException } from "./problem-details";

/**
 * `exceptionFactory` for Nest's `ValidationPipe`: a 400 problem whose `errors`
 * name every invalid field, nested ones included (`lines[2].amount`).
 *
 * ```ts
 * new ValidationPipe({
 *   transform: true,
 *   whitelist: true,
 *   forbidNonWhitelisted: true,
 *   exceptionFactory: problemValidationExceptionFactory,
 * });
 * ```
 */
export function problemValidationExceptionFactory(
  errors: ValidationError[],
): ProblemException {
  const fieldErrors = flattenValidationErrors(errors);
  return new ProblemException({
    status: 400,
    detail: validationDetail(fieldErrors),
    extensions: { errors: fieldErrors },
  });
}

/** One entry per failed constraint, depth first, in the order class-validator reports them. */
export function flattenValidationErrors(
  errors: ValidationError[],
  parentPath = "",
): FieldError[] {
  const result: FieldError[] = [];
  for (const error of errors) {
    const field = joinPath(parentPath, error.property);
    for (const message of Object.values(error.constraints ?? {})) {
      result.push({ field, message });
    }
    if (error.children?.length) {
      result.push(...flattenValidationErrors(error.children, field));
    }
  }
  return result;
}

function joinPath(parent: string, property: string): string {
  if (/^\d+$/.test(property)) return `${parent}[${property}]`;
  return parent ? `${parent}.${property}` : property;
}

// A single error is shown as-is, so a form with one bad field reads naturally;
// more than one would make `detail` a paragraph, so it only counts them.
function validationDetail(errors: FieldError[]): string {
  if (errors.length === 1) return errors[0]!.message;
  if (errors.length === 0) return "The request is invalid";
  const fields = new Set(errors.map((e) => e.field)).size;
  return fields === 1
    ? `${errors.length} problems with ${errors[0]!.field}`
    : `${fields} fields are invalid`;
}
