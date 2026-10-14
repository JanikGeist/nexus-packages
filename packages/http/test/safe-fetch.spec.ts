import * as http from "node:http";
import * as https from "node:https";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import {
  assertFetchable,
  BlockedUrlError,
  createSafeAgent,
  isPublicAddress,
  safeFetch,
  UpstreamError,
} from "../src/safe-fetch";

/**
 * Real sockets on loopback. 127.0.0.2 stands in for "the public internet" (the
 * only address the test policy allows); 127.0.0.1 is "the internal network",
 * and the point of most tests below is that it never sees a request.
 */
const PUBLIC_IP = "127.0.0.2";
const INTERNAL_IP = "127.0.0.1";
const allowPublic = (address: string): boolean => address === PUBLIC_IP;

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;

interface TestServer {
  port: number;
  hits: http.IncomingMessage[];
  handle: (handler: Handler) => void;
  close: () => Promise<void>;
}

async function listen(host: string, port = 0): Promise<TestServer> {
  const hits: http.IncomingMessage[] = [];
  let handler: Handler = (_req, res) => res.end("ok");
  const server = http.createServer((req, res) => {
    hits.push(req);
    handler(req, res);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", (err: NodeJS.ErrnoException) =>
      reject(
        err.code === "EADDRNOTAVAIL"
          ? new Error(
              `Cannot bind ${host}; on macOS add it with: sudo ifconfig lo0 alias ${host}`,
            )
          : err,
      ),
    );
    server.listen(port, host, resolve);
  });
  return {
    port: (server.address() as AddressInfo).port,
    hits,
    handle: (h) => (handler = h),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

describe("isPublicAddress", () => {
  it.each([
    "127.0.0.1",
    "10.0.0.5",
    "172.16.4.1",
    "172.31.255.254",
    "192.168.1.1",
    "169.254.169.254", // cloud metadata, the classic SSRF target
    "100.64.0.1",
    "0.0.0.0",
    "192.0.2.1",
    "224.0.0.1",
    "255.255.255.255",
    "::1",
    "::",
    "fe80::1",
    "fd00::1",
    "ff02::1",
    "::ffff:127.0.0.1", // IPv4 in an IPv6 coat
    "::ffff:7f00:1", // the same address as the URL parser rewrites it
    "::ffff:a9fe:a9fe", // ::ffff:169.254.169.254
    "::7f00:1", // IPv4-compatible
    "2002:7f00:1::", // 6to4 carrying loopback
    "64:ff9b::7f00:1", // NAT64 carrying loopback
    "2001::1", // Teredo
    "2001:db8::1", // documentation
    "fe80::1%eth0", // zone id names an interface
    "not-an-ip",
  ])("refuses %s", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each([
    "8.8.8.8",
    "1.1.1.1",
    "172.32.0.1",
    "2606:4700::1111",
    "2a00:1450:4001:82f::200e",
    "2002:0808:0808::", // 6to4 carrying a public address
  ])("allows %s", (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });
});

describe("assertFetchable", () => {
  const resolve = jest.fn<Promise<string[]>, [string]>();
  beforeEach(() => {
    resolve.mockReset();
    resolve.mockResolvedValue(["93.184.216.34"]);
  });

  it.each(["file:///etc/passwd", "gopher://x/", "ftp://example.com/x"])(
    "refuses the scheme in %s",
    async (url) => {
      await expect(assertFetchable(new URL(url), { resolve })).rejects.toThrow(
        BlockedUrlError,
      );
    },
  );

  it("refuses plain http when httpsOnly", async () => {
    await expect(
      assertFetchable(new URL("http://example.com/"), {
        resolve,
        httpsOnly: true,
      }),
    ).rejects.toThrow(BlockedUrlError);
  });

  it("refuses credentials in the URL", async () => {
    await expect(
      assertFetchable(new URL("https://user:pass@example.com/"), { resolve }),
    ).rejects.toThrow(BlockedUrlError);
  });

  it("refuses a port that isn't allowed", async () => {
    await expect(
      assertFetchable(new URL("http://example.com:3306/"), { resolve }),
    ).rejects.toThrow(BlockedUrlError);
  });

  it("refuses an internal service by name", async () => {
    resolve.mockResolvedValue(["172.18.0.4"]);
    await expect(
      assertFetchable(new URL("http://nexus-user/"), { resolve }),
    ).rejects.toThrow(BlockedUrlError);
  });

  it("refuses a name that resolves to both a public and a private address", async () => {
    resolve.mockResolvedValue(["93.184.216.34", "127.0.0.1"]);
    await expect(
      assertFetchable(new URL("https://mixed.test/"), { resolve }),
    ).rejects.toThrow(BlockedUrlError);
  });

  /** May be temporary (DNS down), so callers can tell it from a refusal. */
  it("reports a name that doesn't resolve as an upstream error", async () => {
    resolve.mockRejectedValue(new Error("ENOTFOUND"));
    await expect(
      assertFetchable(new URL("https://gone.test/"), { resolve }),
    ).rejects.toThrow(UpstreamError);
  });

  /** Through `new URL`, which rewrites `[::ffff:127.0.0.1]` to `[::ffff:7f00:1]`. */
  it.each([
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:169.254.169.254]/",
    "http://[::7f00:1]/",
    "http://[2002:7f00:1::]/",
  ])("refuses %s as the URL parser rewrites it", async (url) => {
    await expect(assertFetchable(new URL(url), { resolve })).rejects.toThrow(
      BlockedUrlError,
    );
    expect(resolve).not.toHaveBeenCalled();
  });

  it("allows an ordinary public host", async () => {
    await expect(
      assertFetchable(new URL("https://example.com/page"), { resolve }),
    ).resolves.toBeUndefined();
  });
});

describe("safeFetch", () => {
  let site: TestServer;
  let internal: TestServer;

  beforeAll(async () => {
    site = await listen(PUBLIC_IP);
    // Same port on the internal address, so a rebound name lands on it.
    internal = await listen(INTERNAL_IP, site.port);
  });
  afterAll(async () => {
    await site.close();
    await internal.close();
  });
  beforeEach(() => {
    site.hits.length = 0;
    internal.hits.length = 0;
    site.handle((_req, res) => {
      res.setHeader("content-type", "text/html");
      res.end("<html>hi</html>");
    });
  });

  const options = (
    resolve: (host: string) => Promise<string[]>,
    extra: Partial<Parameters<typeof safeFetch>[1]> = {},
  ): Parameters<typeof safeFetch>[1] => ({
    maxBytes: 1024,
    timeoutMs: 2000,
    resolve,
    isAllowedAddress: allowPublic,
    allowedPorts: [site.port],
    ...extra,
  });
  const url = (path = "/", host = "site.test"): string =>
    `http://${host}:${site.port}${path}`;

  it("returns status, headers, body and the final URL, with the host name kept", async () => {
    const resolve = jest.fn(async () => [PUBLIC_IP]);

    const res = await safeFetch(url("/page"), options(resolve));

    expect(res).toMatchObject({
      url: url("/page"),
      status: 200,
      ok: true,
      contentType: "text/html",
    });
    expect(res.body.toString()).toBe("<html>hi</html>");
    expect(site.hits[0]?.headers.host).toBe(`site.test:${site.port}`);
    // Resolved once: the socket dialled the checked address, no second lookup.
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  /**
   * The acceptance test of TKT-129: a host that answers public on the first
   * lookup and private on the second is never contacted on the private one.
   */
  describe("DNS rebinding", () => {
    const rebinding = () => {
      let calls = 0;
      return jest.fn(async () => (calls++ === 0 ? [PUBLIC_IP] : [INTERNAL_IP]));
    };

    /**
     * The pinning itself: within one hop the name is resolved once and the
     * socket dials that address. A check that resolved and then let Node
     * resolve again for the connect would get the internal answer and land on
     * the internal server.
     */
    it("one hop: resolved once, and the checked address is the one dialled", async () => {
      const resolve = rebinding();

      const res = await safeFetch(url(), options(resolve));

      expect(res.status).toBe(200);
      expect(resolve).toHaveBeenCalledTimes(1);
      expect(site.hits).toHaveLength(1);
      expect(internal.hits).toHaveLength(0);
    });

    it("a URL checked when stored is checked again when fetched", async () => {
      const resolve = rebinding();

      await assertFetchable(new URL(url()), {
        resolve,
        isAllowedAddress: allowPublic,
        allowedPorts: [site.port],
      });
      await expect(safeFetch(url(), options(resolve))).rejects.toThrow(
        BlockedUrlError,
      );

      expect(internal.hits).toHaveLength(0);
    });

    it("a redirect back to the same host that now resolves privately", async () => {
      const resolve = rebinding();
      site.handle((_req, res) => {
        res.writeHead(302, { location: url("/again") });
        res.end();
      });

      await expect(safeFetch(url(), options(resolve))).rejects.toThrow(
        BlockedUrlError,
      );

      expect(site.hits).toHaveLength(1);
      expect(internal.hits).toHaveLength(0);
    });
  });

  it("follows a redirect to an allowed host", async () => {
    site.handle((req, res) => {
      if (req.url === "/") {
        res.writeHead(301, { location: "/moved" });
        res.end();
      } else res.end("moved here");
    });

    const res = await safeFetch(
      url(),
      options(async () => [PUBLIC_IP]),
    );

    expect(res.url).toBe(url("/moved"));
    expect(res.body.toString()).toBe("moved here");
  });

  it("refuses a redirect to an internal IP literal without dialling it", async () => {
    site.handle((_req, res) => {
      res.writeHead(302, { location: `http://${INTERNAL_IP}:${site.port}/` });
      res.end();
    });

    await expect(
      safeFetch(
        url(),
        options(async () => [PUBLIC_IP]),
      ),
    ).rejects.toThrow(BlockedUrlError);
    expect(internal.hits).toHaveLength(0);
  });

  it("dials an allowed IP literal directly", async () => {
    const resolve = jest.fn(async () => [PUBLIC_IP]);

    const res = await safeFetch(url("/", PUBLIC_IP), options(resolve));

    expect(res.status).toBe(200);
    expect(resolve).not.toHaveBeenCalled();
  });

  it("gives up after too many redirects", async () => {
    site.handle((_req, res) => {
      res.writeHead(302, { location: "/next" });
      res.end();
    });

    await expect(
      safeFetch(
        url(),
        options(async () => [PUBLIC_IP]),
      ),
    ).rejects.toThrow(/more than 3 redirects/);
    // Asserted, or the test would pass with a limit of zero too.
    expect(site.hits).toHaveLength(4);
  });

  it("does not follow a redirect for a POST, and sends the body", async () => {
    const bodies: string[] = [];
    site.handle((req, res) => {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString()));
      req.on("end", () => {
        bodies.push(body);
        res.writeHead(307, { location: "/elsewhere" });
        res.end();
      });
    });

    const res = await safeFetch(
      url("/hook"),
      options(async () => [PUBLIC_IP], {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"a":1}',
      }),
    );

    expect(res.status).toBe(307);
    expect(res.ok).toBe(false);
    expect(bodies).toEqual(['{"a":1}']);
    expect(site.hits).toHaveLength(1);
  });

  it("returns a non-2xx status instead of throwing", async () => {
    site.handle((_req, res) => {
      res.statusCode = 403;
      res.end("nope");
    });

    const res = await safeFetch(
      url(),
      options(async () => [PUBLIC_IP]),
    );

    expect(res).toMatchObject({ status: 403, ok: false });
    expect(res.body.toString()).toBe("nope");
  });

  /** Content-Length is a claim by the server being defended against. */
  it("stops reading past maxBytes, whatever Content-Length says", async () => {
    site.handle((_req, res) => {
      res.end("x".repeat(4096));
    });

    await expect(
      safeFetch(
        url(),
        options(async () => [PUBLIC_IP]),
      ),
    ).rejects.toThrow(/exceeds 1024 bytes/);
  });

  it("truncates instead of failing when asked to", async () => {
    site.handle((_req, res) => res.end("x".repeat(4096)));

    const res = await safeFetch(
      url(),
      options(async () => [PUBLIC_IP], { onOversize: "truncate" }),
    );

    expect(res.body.byteLength).toBe(1024);
  });

  it("decodes gzip and caps the decoded size (a zip bomb stops at maxBytes)", async () => {
    const bomb = gzipSync(Buffer.alloc(10 * 1024 * 1024));
    site.handle((_req, res) => {
      res.writeHead(200, { "content-encoding": "gzip" });
      res.end(bomb);
    });

    const truncated = await safeFetch(
      url(),
      options(async () => [PUBLIC_IP], { onOversize: "truncate" }),
    );
    expect(truncated.body.byteLength).toBe(1024);

    site.handle((_req, res) => {
      res.writeHead(200, { "content-encoding": "gzip" });
      res.end(gzipSync("<html>small</html>"));
    });
    const small = await safeFetch(
      url(),
      options(async () => [PUBLIC_IP]),
    );
    expect(small.body.toString()).toBe("<html>small</html>");
  });

  it("times out a server that never answers", async () => {
    site.handle(() => undefined);

    await expect(
      safeFetch(
        url(),
        options(async () => [PUBLIC_IP], { timeoutMs: 200 }),
      ),
    ).rejects.toThrow(UpstreamError);
  });

  it("never dials a refused URL", async () => {
    const resolve = jest.fn(async () => [PUBLIC_IP]);
    await expect(
      safeFetch("file:///etc/passwd", options(resolve)),
    ).rejects.toThrow(BlockedUrlError);
    await expect(safeFetch("not a url", options(resolve))).rejects.toThrow(
      BlockedUrlError,
    );
    expect(resolve).not.toHaveBeenCalled();
  });
});

describe("createSafeAgent", () => {
  let internal: TestServer;
  beforeAll(async () => {
    internal = await listen(INTERNAL_IP);
  });
  afterAll(() => internal.close());

  const get = (target: string, agent: http.Agent) =>
    new Promise<number>((resolve, reject) => {
      http
        .get(target, { agent }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        })
        .once("error", reject);
    });

  it("refuses a name that resolves to an internal address", async () => {
    const agent = createSafeAgent("http:", {
      resolve: async () => [INTERNAL_IP],
    });

    await expect(
      get(`http://internal.test:${internal.port}/`, agent),
    ).rejects.toThrow(BlockedUrlError);
    expect(internal.hits).toHaveLength(0);
  });

  /** Node never looks up an IP literal, so the agent checks it itself. */
  it("refuses an internal IP literal", async () => {
    const agent = createSafeAgent("http:");

    await expect(
      get(`http://${INTERNAL_IP}:${internal.port}/`, agent),
    ).rejects.toThrow(BlockedUrlError);
    expect(internal.hits).toHaveLength(0);
  });

  /** web-push refuses any agent that isn't one (`instanceof https.Agent`). */
  it("is an https.Agent for https", () => {
    const agent = createSafeAgent("https:");
    expect(agent).toBeInstanceOf(https.Agent);
    agent.destroy();
  });

  it("connects when the policy allows the address", async () => {
    const agent = createSafeAgent("http:", {
      resolve: async () => [INTERNAL_IP],
      isAllowedAddress: (a) => a === INTERNAL_IP,
    });

    await expect(get(`http://ok.test:${internal.port}/`, agent)).resolves.toBe(
      200,
    );
    agent.destroy();
  });
});
