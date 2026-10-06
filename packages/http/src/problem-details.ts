import { HttpException } from "@nestjs/common";
import { STATUS_CODES } from "node:http";

/** Media type of every error response (RFC 9457, section 3). */
export const PROBLEM_JSON = "application/problem+json";

/** Base of the type URIs for problems a client has to tell apart. */
export const PROBLEM_TYPE_BASE = "https://nexusofconstructs.de/problems/";

/** One invalid input field, as listed in a validation problem's `errors`. */
export interface FieldError {
  /** Path to the field, e.g. `title` or `lines[2].amount`. */
  field: string;
  message: string;
}

/**
 * An RFC 9457 Problem Details object. Extension members (like `errors` on a
 * validation problem) sit next to the standard ones.
 */
export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance?: string;
  [extension: string]: unknown;
}

/**
 * The type URI for a problem the frontend has to react to specifically,
 * e.g. `problemType("ingredient-in-use")`. List each one in the service README.
 */
export function problemType(slug: string): string {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) {
    throw new Error(`Problem type slug must be lower-kebab-case: "${slug}"`);
  }
  return PROBLEM_TYPE_BASE + slug;
}

/** The HTTP reason phrase for a status, used as `title` of `about:blank` problems. */
export function statusTitle(status: number): string {
  return STATUS_CODES[status] ?? "Error";
}

export interface ProblemInit {
  status: number;
  /** One short sentence for this occurrence; it is what the UI shows. */
  detail: string;
  /** Defaults to `about:blank`. Use `problemType()` for a specific problem. */
  type?: string;
  /** Defaults to the status phrase. Required in practice when `type` is set. */
  title?: string;
  /** Extension members, e.g. `{ errors: [...] }`. */
  extensions?: Record<string, unknown>;
}

const RESERVED = new Set(["type", "title", "status", "detail", "instance"]);

/**
 * Throw this for an error whose body needs more than a status and a message:
 * a specific problem type, or extension members.
 *
 * ```ts
 * throw new ProblemException({
 *   status: 409,
 *   type: problemType("ingredient-in-use"),
 *   title: "Ingredient in use",
 *   detail: "Remove it from 3 recipes first",
 *   extensions: { recipeCount: 3 },
 * });
 * ```
 *
 * Plain Nest exceptions (`NotFoundException("Recipe not found")`) need no
 * wrapping; the filter turns their message into `detail`.
 */
export class ProblemException extends HttpException {
  readonly problem: ProblemDetails;

  constructor(init: ProblemInit) {
    const type = init.type ?? "about:blank";
    if (type !== "about:blank" && !init.title) {
      throw new Error("A ProblemException with its own type needs a title");
    }
    for (const key of Object.keys(init.extensions ?? {})) {
      if (RESERVED.has(key)) {
        throw new Error(`"${key}" is a standard member, not an extension`);
      }
    }
    const problem: ProblemDetails = {
      ...init.extensions,
      type,
      title: init.title ?? statusTitle(init.status),
      status: init.status,
      detail: init.detail,
    };
    super(problem, init.status);
    this.problem = problem;
  }
}
