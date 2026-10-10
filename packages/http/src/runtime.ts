import type { INestApplication } from "@nestjs/common";

/**
 * Process and HTTP defaults every service applies in `configureApp()`:
 * - shutdown hooks, so SIGTERM from `docker stop` closes the HTTP server, SSE
 *   streams, AMQP channels and Prisma before the container is killed (Docker
 *   sends SIGKILL after 10 s otherwise);
 * - no `X-Powered-By: Express` header, which only helps fingerprinting.
 */
export function applyRuntimeDefaults(app: INestApplication): void {
  app.enableShutdownHooks();

  // Only Express has this switch; another adapter simply doesn't send the header.
  const instance: unknown = app.getHttpAdapter().getInstance();
  const disable = (instance as { disable?: unknown } | null)?.disable;
  if (typeof disable === "function") {
    (instance as { disable(setting: string): void }).disable("x-powered-by");
  }
}
