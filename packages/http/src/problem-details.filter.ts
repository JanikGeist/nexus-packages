import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Logger,
} from "@nestjs/common";
import type { ProblemDetails } from "./problem-details";
import { PROBLEM_JSON, ProblemException, statusTitle } from "./problem-details";

/** The slices of Express' request and response the filter uses, kept structural like the authz package. */
interface HttpRequest {
  headers: Record<string, string | string[] | undefined>;
  originalUrl?: string;
  url?: string;
}

interface HttpResponse {
  headersSent: boolean;
  statusCode: number;
  setHeader(name: string, value: string): unknown;
  end(body?: string): unknown;
}

/**
 * Turns every exception from an HTTP route into an RFC 9457 Problem Details
 * response (`application/problem+json`). Register it once in `configureApp()`:
 *
 * ```ts
 * app.useGlobalFilters(new ProblemDetailsFilter());
 * ```
 *
 * 4xx keep the exception's message as `detail`. 5xx always get a generic
 * `detail` (unless thrown as a `ProblemException`), and are logged once with
 * their stack, because their message may carry internals.
 */
@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger("ProblemDetails");

  catch(exception: unknown, host: ArgumentsHost): void {
    // Message consumers and other non-HTTP contexts handle their own errors.
    if (host.getType() !== "http") throw exception;

    const http = host.switchToHttp();
    const req = http.getRequest<HttpRequest>();
    const res = http.getResponse<HttpResponse>();

    const problem = problemFromException(exception);
    if (problem.status >= 500 && !(exception instanceof ProblemException)) {
      this.logger.error(
        `${problem.status} on ${requestPath(req)}: ${errorMessage(exception)}`,
        exception instanceof Error ? exception.stack : undefined,
      );
    }

    // A stream (SSE, download) that already started can't switch to an error body.
    if (res.headersSent) {
      res.end();
      return;
    }

    const body: ProblemDetails = { ...problem, instance: instancePath(req) };
    res.statusCode = problem.status;
    res.setHeader("Content-Type", `${PROBLEM_JSON}; charset=utf-8`);
    res.end(JSON.stringify(body));
  }
}

/**
 * Maps any thrown value to a Problem Details object (without `instance`).
 * Exported for nexus-mcp and tests; services use the filter.
 */
export function problemFromException(exception: unknown): ProblemDetails {
  if (exception instanceof ProblemException) return { ...exception.problem };

  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    return basicProblem(status, httpExceptionDetail(exception));
  }

  const parserError = bodyParserError(exception);
  if (parserError) return parserError;

  const prismaError = prismaProblem(exception);
  if (prismaError) return prismaError;

  return basicProblem(500, "");
}

function basicProblem(status: number, detail: string): ProblemDetails {
  const title = statusTitle(status);
  return {
    type: "about:blank",
    title,
    status,
    detail: status >= 500 ? serverErrorDetail(status) : detail || title,
  };
}

function serverErrorDetail(status: number): string {
  return status === 502 || status === 503 || status === 504
    ? "The service is temporarily unavailable. Please try again."
    : "Something went wrong on our side. Please try again.";
}

function httpExceptionDetail(exception: HttpException): string {
  const response = exception.getResponse();
  if (typeof response === "string") return response;
  if (isRecord(response)) {
    const { message } = response;
    if (typeof message === "string") return message;
    // Nest's default ValidationPipe factory reports a list of messages.
    if (Array.isArray(message)) {
      return message.filter((m) => typeof m === "string").join("; ");
    }
  }
  return exception.message;
}

// body-parser rejects bodies before Nest's pipeline with http-errors objects;
// `expose` marks the 4xx ones whose message is safe to show. (Invalid JSON is
// a SyntaxError, which Nest already turns into a BadRequestException.)
function bodyParserError(exception: unknown): ProblemDetails | null {
  if (!isRecord(exception) || exception["expose"] !== true) return null;
  const status = exception["status"] ?? exception["statusCode"];
  if (typeof status !== "number" || status < 400 || status > 499) return null;

  const type = exception["type"];
  if (type === "entity.too.large") {
    return basicProblem(413, "The request body is too large");
  }
  const message = exception["message"];
  return basicProblem(status, typeof message === "string" ? message : "");
}

// Duck-typed so the package doesn't depend on @prisma/client.
function prismaProblem(exception: unknown): ProblemDetails | null {
  if (!isRecord(exception)) return null;
  if (exception["name"] !== "PrismaClientKnownRequestError") return null;
  switch (exception["code"]) {
    case "P2025":
      return basicProblem(404, "The resource was not found");
    case "P2002":
      return basicProblem(409, "This conflicts with an existing entry");
    default:
      return null;
  }
}

function instancePath(req: HttpRequest): string {
  // Traefik's strip-prefix middleware records what it removed, so the
  // instance matches the URL the client actually called.
  const prefix = req.headers["x-forwarded-prefix"];
  return (typeof prefix === "string" ? prefix : "") + requestPath(req);
}

function requestPath(req: HttpRequest): string {
  const url = req.originalUrl ?? req.url ?? "";
  const query = url.indexOf("?");
  return query === -1 ? url : url.slice(0, query);
}

function errorMessage(exception: unknown): string {
  if (exception instanceof Error) return exception.message;
  return String(exception);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
