import { BlockList, isIP } from "node:net";

/**
 * IPv4 ranges that are not the public internet. A user-supplied URL pointing
 * here would reach the Docker networks, the VPS or the cloud metadata service.
 */
const NON_PUBLIC_V4 = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8], // RFC 1918
  ["100.64.0.0", 10], // CGNAT, also Tailscale
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12], // RFC 1918, Docker networks
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.168.0.0", 16], // RFC 1918
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
] as const) {
  NON_PUBLIC_V4.addSubnet(net, prefix, "ipv4");
}

/**
 * True if the address is a routable public unicast address.
 *
 * IPv4 is a denylist. IPv6 is an allowlist of global unicast (`2000::/3`),
 * decided on the address's bytes: the URL parser rewrites `[::ffff:127.0.0.1]`
 * to `[::ffff:7f00:1]`, and loopback has several more spellings (IPv4-compatible,
 * NAT64, 6to4), so matching text is a losing game. Requiring global unicast
 * refuses all of them by construction.
 */
export function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return !NON_PUBLIC_V4.check(address, "ipv4");
  if (version === 6) return isPublicIPv6(address);
  return false;
}

function isPublicIPv6(address: string): boolean {
  const bytes = ipv6Bytes(address);
  if (!bytes) return false;
  const [b0 = 0, b1 = 0, b2 = 0, b3 = 0] = bytes;

  // Global unicast only: excludes loopback, unspecified, link-local, unique
  // local, multicast, NAT64 and every IPv4-in-IPv6 form outside 2000::/3.
  if ((b0 & 0xe0) !== 0x20) return false;
  if (b0 === 0x20 && b1 === 0x01) {
    // 2001::/23: IETF protocol assignments, incl. Teredo (2001::/32), which
    // carries an obfuscated IPv4 address.
    if (b2 < 0x02) return false;
    // 2001:db8::/32: documentation, never routed.
    if (b2 === 0x0d && b3 === 0xb8) return false;
  }
  // 2002::/16: 6to4 reaches the IPv4 address in the next four bytes.
  if (b0 === 0x20 && b1 === 0x02) {
    return isPublicAddress(bytes.slice(2, 6).join("."));
  }
  return true;
}

/**
 * Expands an IPv6 address to its sixteen bytes, or null if it will not parse.
 * Node has no built-in for this, and the decision has to be numeric.
 */
function ipv6Bytes(address: string): number[] | null {
  // A zone id ("fe80::1%eth0") names an interface, never a public host.
  if (address.includes("%")) return null;

  const halves = address.split("::");
  if (halves.length > 2) return null;

  const parse = (part: string): number[] | null => {
    if (part === "") return [];
    const bytes: number[] = [];
    for (const group of part.split(":")) {
      // A trailing dotted quad ("::ffff:127.0.0.1") fills the last four bytes.
      if (group.includes(".")) {
        const octets = group.split(".");
        if (octets.length !== 4) return null;
        for (const octet of octets) {
          const value = Number(octet);
          if (!Number.isInteger(value) || value < 0 || value > 255) return null;
          bytes.push(value);
        }
        continue;
      }
      if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return null;
      const value = Number.parseInt(group, 16);
      bytes.push(value >> 8, value & 0xff);
    }
    return bytes;
  };

  const head = parse(halves[0] ?? "");
  const tail = halves.length === 2 ? parse(halves[1] ?? "") : [];
  if (!head || !tail) return null;
  if (halves.length === 1) return head.length === 16 ? head : null;

  const gap = 16 - head.length - tail.length;
  if (gap < 0) return null;
  return [...head, ...new Array<number>(gap).fill(0), ...tail];
}
