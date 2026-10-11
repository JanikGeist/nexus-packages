import { NotFoundException, Param, ParseUUIDPipe } from "@nestjs/common";

/**
 * A route parameter that must be a UUID; one that isn't is a 404, since no
 * resource can have it. Express 5 (NestJS 11) takes no inline route patterns
 * like `:id([0-9a-f]{8}-…)` any more, which used to answer such a path with a
 * 404 by not matching it; this keeps that answer. Same shape as before
 * (8-4-4-4-12 hex, any version).
 */
export function UuidParam(name: string): ParameterDecorator {
  return Param(
    name,
    new ParseUUIDPipe({
      exceptionFactory: () => new NotFoundException("Not found"),
    }),
  );
}
