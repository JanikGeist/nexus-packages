import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import * as http from "node:http";
import * as https from "node:https";
import { pipeline, type Readable } from "node:stream";
import * as zlib from "node:zlib";
import { createSafeAgent, resolveAllowed, type AddressPolicy } from "./connect";
import { BlockedUrlError, UpstreamError } from "./errors";

export interface SafeFetchOptions extends AddressPolicy {
  /** Defaults to GET. Redirects are only followed for GET and HEAD. */
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  /** Hard ceiling on the (decoded) body, enforced while reading, never taken from Content-Length. */
  maxBytes: number;
  /** Budget for one hop. */
  timeoutMs: number;
  /** Budget for the whole call, redirects included. Defaults to `timeoutMs`. */
  deadlineMs?: number;
  /** Defaults to 3. */
  maxRedirects?: number;
  /**
   * A body past `maxBytes`: "error" (default; half an image is no image) or
   * "truncate" (an HTML page's `<head>` is enough).
   */
  onOversize?: "error" | "truncate";
  /** Defaults to 80 and 443: anything else is someone poking around. */
  allowedPorts?: readonly number[];
  /** Refuse plain http, also on redirects. */
  httpsOnly?: boolean;
}

export interface SafeFetchResponse {
  /** The URL the response came from, after any redirects. */
  url: string;
  status: number;
  ok: boolean;
  headers: IncomingHttpHeaders;
  contentType: string;
  body: Buffer;
}

const DEFAULT_PORTS: readonly number[] = [80, 443];
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * Throws unless the URL may be requested: scheme, credentials, port, and every
 * address its host resolves to. {@link safeFetch} runs it on every hop; it is
 * exported for checks at input time (e.g. before storing a URL).
 */
export async function assertFetchable(
  url: URL,
  options: Pick<
    SafeFetchOptions,
    "allowedPorts" | "httpsOnly" | "resolve" | "isAllowedAddress"
  > = {},
): Promise<void> {
  checkUrl(url, options);
  await resolveAllowed(hostOf(url), options);
}

function checkUrl(
  url: URL,
  options: Pick<SafeFetchOptions, "allowedPorts" | "httpsOnly">,
): void {
  const schemes = options.httpsOnly ? ["https:"] : ["http:", "https:"];
  if (!schemes.includes(url.protocol)) {
    throw new BlockedUrlError(`unsupported scheme ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new BlockedUrlError("credentials in URL");
  }
  const port = url.port
    ? Number.parseInt(url.port, 10)
    : url.protocol === "https:"
      ? 443
      : 80;
  if (!(options.allowedPorts ?? DEFAULT_PORTS).includes(port)) {
    throw new BlockedUrlError(`port ${port} is not allowed`);
  }
}

/** A bracketed IPv6 literal arrives as "[::1]"; everything else wants it bare. */
function hostOf(url: URL): string {
  return url.hostname.replace(/^\[(.*)\]$/, "$1");
}

/**
 * Requests a URL a user supplied, without letting it reach anything but the
 * public internet (OWASP API7:2023, SSRF).
 *
 * - every hop's URL is checked (scheme, credentials, port), redirects are
 *   followed by hand so a public host can't `302` into the Docker network;
 * - the host is resolved **once** per connection and the socket dials exactly
 *   the checked address, so DNS rebinding (public on the check, private on the
 *   connect) has no second lookup to exploit;
 * - the body is capped while reading, after decompression; one deadline bounds
 *   the whole call.
 *
 * Any status is returned (`ok` for 2xx); only refusals and transport failures
 * throw ({@link BlockedUrlError}, {@link UpstreamError}).
 */
export async function safeFetch(
  rawUrl: string | URL,
  options: SafeFetchOptions,
): Promise<SafeFetchResponse> {
  let current: URL;
  try {
    current = new URL(rawUrl);
  } catch {
    throw new BlockedUrlError("not a URL");
  }

  const method = (options.method ?? "GET").toUpperCase();
  const follow = method === "GET" || method === "HEAD";
  const maxRedirects = options.maxRedirects ?? 3;
  // One deadline for the whole call, combined with a per-hop timeout: a chain
  // of slow redirects must not hold the caller for timeoutMs * hops.
  const deadline = AbortSignal.timeout(options.deadlineMs ?? options.timeoutMs);

  for (let hop = 0; ; hop++) {
    checkUrl(current, options);
    const res = await requestOnce(current, method, options, deadline);

    if (follow && REDIRECTS.has(res.status)) {
      const location = res.headers.location;
      res.stream.destroy();
      if (!location) {
        throw new UpstreamError(`${res.status} without a Location`, res.status);
      }
      if (hop >= maxRedirects) {
        throw new UpstreamError(`more than ${maxRedirects} redirects`, null);
      }
      try {
        current = new URL(location, current);
      } catch {
        throw new BlockedUrlError("redirect to an unparseable URL");
      }
      continue;
    }

    const body =
      method === "HEAD"
        ? (res.stream.destroy(), Buffer.alloc(0))
        : await readCapped(
            decode(res.stream, res.headers["content-encoding"]),
            options.maxBytes,
            options.onOversize ?? "error",
          );
    return {
      url: current.toString(),
      status: res.status,
      ok: res.status >= 200 && res.status < 300,
      headers: res.headers,
      contentType: res.headers["content-type"] ?? "application/octet-stream",
      body,
    };
  }
}

interface RawResponse {
  status: number;
  headers: IncomingHttpHeaders;
  stream: IncomingMessage;
}

function requestOnce(
  url: URL,
  method: string,
  options: SafeFetchOptions,
  deadline: AbortSignal,
): Promise<RawResponse> {
  // One agent per hop, no keep-alive: nothing outlives the call, and no
  // pooled socket can be reused for a host that later resolves elsewhere.
  const agent = createSafeAgent(url.protocol as "http:" | "https:", {
    resolve: options.resolve,
    isAllowedAddress: options.isAllowedAddress,
  });
  const transport = url.protocol === "https:" ? https : http;
  const signal = AbortSignal.any([
    deadline,
    AbortSignal.timeout(options.timeoutMs),
  ]);

  return new Promise<RawResponse>((resolve, reject) => {
    const req = transport.request(
      url,
      {
        method,
        agent,
        signal,
        headers: {
          "accept-encoding": "gzip, deflate, br",
          ...options.headers,
          ...(options.body !== undefined
            ? { "content-length": String(Buffer.byteLength(options.body)) }
            : {}),
        },
      },
      (res) => {
        // The body is read after this resolves, so the agent goes once it ends.
        res.once("close", () => agent.destroy());
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          stream: res,
        });
      },
    );
    req.once("error", (err) => {
      agent.destroy();
      if (err instanceof BlockedUrlError || err instanceof UpstreamError) {
        reject(err);
      } else {
        reject(
          new UpstreamError(`${url.host} is unreachable: ${err.message}`, null),
        );
      }
    });
    req.end(options.body);
  });
}

/**
 * Undoes Content-Encoding; the cap applies to the decoded bytes, so a zip bomb
 * stops at maxBytes. `pipeline`, not `pipe`: an aborted or failed response
 * must fail the decoder too, and destroying the decoder must close the socket.
 */
function decode(
  stream: IncomingMessage,
  encoding: string | undefined,
): Readable {
  const decoder = (() => {
    switch (encoding?.trim().toLowerCase()) {
      case "gzip":
      case "x-gzip":
        return zlib.createGunzip();
      case "deflate":
        return zlib.createInflate();
      case "br":
        return zlib.createBrotliDecompress();
      default:
        return null;
    }
  })();
  if (!decoder) return stream;
  pipeline(stream, decoder, () => undefined);
  return decoder;
}

async function readCapped(
  stream: Readable,
  maxBytes: number,
  onOversize: "error" | "truncate",
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of stream) {
      const buf = chunk as Buffer;
      total += buf.byteLength;
      if (total > maxBytes) {
        if (onOversize === "error") {
          throw new UpstreamError(`response exceeds ${maxBytes} bytes`, null);
        }
        // Keep what fits and stop pulling: the cap bounds memory, it doesn't reject large pages.
        chunks.push(buf.subarray(0, buf.byteLength - (total - maxBytes)));
        break;
      }
      chunks.push(buf);
    }
  } catch (err) {
    if (err instanceof UpstreamError) throw err;
    throw new UpstreamError(
      `reading the response failed: ${String(err)}`,
      null,
    );
  } finally {
    stream.destroy();
  }
  return Buffer.concat(chunks);
}
