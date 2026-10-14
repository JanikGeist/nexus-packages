import { lookup as dnsLookup } from "node:dns/promises";
import type { LookupAddress, LookupOptions } from "node:dns";
import * as http from "node:http";
import * as https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import type { Duplex } from "node:stream";
import { isPublicAddress } from "./address";
import { BlockedUrlError, UpstreamError } from "./errors";

/** Resolves a host name to every address it points to. */
export type ResolveHost = (hostname: string) => Promise<string[]>;

export interface AddressPolicy {
  /** Replaces DNS resolution (tests, e.g. a resolver that rebinds). */
  resolve?: ResolveHost;
  /** Which resolved addresses may be dialled. Defaults to {@link isPublicAddress}. */
  isAllowedAddress?: (address: string) => boolean;
}

const resolveWithDns: ResolveHost = async (hostname) =>
  (await dnsLookup(hostname, { all: true, verbatim: true })).map(
    (a) => a.address,
  );

/**
 * Resolves a name once and refuses it unless every address is allowed.
 *
 * Every address, not just the first: a name that resolves to both a public and
 * a private address must not be reachable through the public half. A name that
 * doesn't resolve is an {@link UpstreamError} (possibly temporary), a refused
 * one a {@link BlockedUrlError}.
 */
export async function resolveAllowed(
  hostname: string,
  policy: AddressPolicy = {},
): Promise<string[]> {
  const allowed = policy.isAllowedAddress ?? isPublicAddress;
  if (isIP(hostname)) {
    if (!allowed(hostname)) {
      throw new BlockedUrlError(`${hostname} is not a public address`);
    }
    return [hostname];
  }

  let addresses: string[];
  try {
    addresses = await (policy.resolve ?? resolveWithDns)(hostname);
  } catch {
    throw new UpstreamError(`${hostname} does not resolve`, null);
  }
  if (addresses.length === 0) {
    throw new UpstreamError(`${hostname} does not resolve`, null);
  }
  for (const address of addresses) {
    if (!allowed(address)) {
      throw new BlockedUrlError(
        `${hostname} resolves to ${address}, not a public address`,
      );
    }
  }
  return addresses;
}

/**
 * A `lookup` for `net.connect` that resolves once and only ever hands out
 * addresses that passed the policy.
 *
 * This is what closes DNS rebinding: the address that was checked is the
 * address the socket connects to, because there is no second resolution. The
 * request keeps the host name, so the Host header, TLS SNI and certificate
 * check are unchanged.
 */
export function createSafeLookup(policy: AddressPolicy = {}): LookupFunction {
  return (hostname, options: LookupOptions, callback) => {
    resolveAllowed(hostname, policy).then(
      (addresses) => {
        const family =
          options.family === "IPv4"
            ? 4
            : options.family === "IPv6"
              ? 6
              : options.family;
        const matching = addresses
          .map((address): LookupAddress => ({ address, family: isIP(address) }))
          .filter((a) => !family || a.family === family);
        const [first] = matching;
        if (!first) {
          callback(
            Object.assign(
              new Error(`${hostname} has no IPv${family} address`),
              {
                code: "ENOTFOUND",
              },
            ),
            "",
          );
          return;
        }
        // Node asks for every address when it races IPv4 and IPv6
        // (autoSelectFamily, on by default since Node 20).
        if (options.all) callback(null, matching);
        else callback(null, first.address, first.family);
      },
      (err: Error) => callback(err, ""),
    );
  };
}

export type SafeAgentOptions = AddressPolicy & http.AgentOptions;

/**
 * An http(s) agent that only connects to allowed addresses: names go through
 * {@link createSafeLookup}; IP literals, which Node never looks up, are checked
 * in `createConnection`. Hand it to any client that takes an agent (e.g.
 * `web-push`'s `sendNotification(…, { agent })`).
 *
 * It does not follow redirects or limit sizes; {@link safeFetch} does.
 */
export function createSafeAgent(
  protocol: "https:",
  options?: SafeAgentOptions,
): https.Agent;
export function createSafeAgent(
  protocol: "http:",
  options?: SafeAgentOptions,
): http.Agent;
export function createSafeAgent(
  protocol: "http:" | "https:",
  options?: SafeAgentOptions,
): http.Agent;
export function createSafeAgent(
  protocol: "http:" | "https:",
  options: SafeAgentOptions = {},
): http.Agent {
  const { resolve, isAllowedAddress, ...agentOptions } = options;
  const policy: AddressPolicy = { resolve, isAllowedAddress };
  const allowed = isAllowedAddress ?? isPublicAddress;
  const lookup = createSafeLookup(policy);

  const guard = (
    host: string | null | undefined,
    callback: ((err: Error | null, stream: Duplex) => void) | undefined,
  ): boolean => {
    const bare = (host ?? "").replace(/^\[(.*)\]$/, "$1");
    if (!isIP(bare) || allowed(bare)) return true;
    const err = new BlockedUrlError(`${bare} is not a public address`);
    if (!callback) throw err;
    callback(err, undefined as never);
    return false;
  };

  if (protocol === "https:") {
    return new (class extends https.Agent {
      override createConnection(
        opts: https.RequestOptions,
        callback?: (err: Error | null, stream: Duplex) => void,
      ): Duplex | null | undefined {
        if (!guard(opts.host, callback)) return undefined;
        return super.createConnection(opts, callback);
      }
    })({ ...agentOptions, lookup });
  }
  return new (class extends http.Agent {
    override createConnection(
      opts: http.ClientRequestArgs,
      callback?: (err: Error | null, stream: Duplex) => void,
    ): Duplex | null | undefined {
      if (!guard(opts.host, callback)) return undefined;
      return super.createConnection(opts, callback);
    }
  })({ ...agentOptions, lookup } as http.AgentOptions);
}
