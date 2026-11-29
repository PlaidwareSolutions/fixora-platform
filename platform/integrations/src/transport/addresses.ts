/**
 * The address classifier of the outbound destination guard (FIX-ECO-006 plan D-5). Pure: it parses
 * IPv4 and IPv6 text itself (no `node:net`), so it reads no clock, environment or network.
 *
 * IPv4: every range below is refused. IPv6: only global unicast (`2000::/3`) may pass, minus the
 * refused ranges inside it; an IPv4-mapped address (`::ffff:0:0/96`) is judged by the IPv4 address
 * it carries and, if allowed, is pinned as that IPv4 address. A zone index (`%`) is refused.
 */

export interface AddressRange {
  readonly cidr: string;
  readonly name: string;
}

/** The refused IPv4 ranges, in the order of the plan's table (D-5). */
export const REFUSED_IPV4_RANGES: readonly AddressRange[] = Object.freeze([
  { cidr: '0.0.0.0/8', name: 'this network, including the unspecified address 0.0.0.0' },
  { cidr: '10.0.0.0/8', name: 'private' },
  { cidr: '100.64.0.0/10', name: 'carrier-grade NAT' },
  { cidr: '127.0.0.0/8', name: 'loopback' },
  { cidr: '169.254.0.0/16', name: 'link-local' },
  { cidr: '172.16.0.0/12', name: 'private' },
  { cidr: '192.0.0.0/24', name: 'IETF protocol assignments' },
  { cidr: '192.0.2.0/24', name: 'documentation (TEST-NET-1)' },
  { cidr: '192.88.99.0/24', name: '6to4 relay anycast (reserved)' },
  { cidr: '192.168.0.0/16', name: 'private' },
  { cidr: '198.18.0.0/15', name: 'benchmarking' },
  { cidr: '198.51.100.0/24', name: 'documentation (TEST-NET-2)' },
  { cidr: '203.0.113.0/24', name: 'documentation (TEST-NET-3)' },
  { cidr: '224.0.0.0/4', name: 'multicast' },
  { cidr: '240.0.0.0/4', name: 'reserved, including the broadcast address 255.255.255.255' },
]);

/** The only IPv6 block that may pass at all: global unicast. */
export const ALLOWED_IPV6_BLOCK = '2000::/3';

/** Refused ranges inside `2000::/3`. Everything outside it is refused too (`::`, `::1`, `fc00::/7`, `fe80::/10`, `ff00::/8`, ...). */
export const REFUSED_IPV6_RANGES: readonly AddressRange[] = Object.freeze([
  { cidr: '2001::/23', name: 'IETF protocol assignments (includes Teredo 2001::/32)' },
  { cidr: '2001:db8::/32', name: 'documentation' },
  { cidr: '2002::/16', name: '6to4 (carries an IPv4 address)' },
  { cidr: '3fff::/20', name: 'documentation' },
]);

export type ParsedAddress =
  { readonly family: 4; readonly value: number } | { readonly family: 6; readonly value: bigint };

const IPV4_PART = /^(?:0|[1-9][0-9]{0,2})$/;

/** Strict dotted-quad decimal; anything else (octal, hex, short forms) is not an IPv4 address here. */
export function parseIPv4(text: string): number | undefined {
  const parts = text.split('.');
  if (parts.length !== 4) return undefined;
  let value = 0;
  for (const part of parts) {
    if (!IPV4_PART.test(part)) return undefined;
    const octet = Number(part);
    if (octet > 255) return undefined;
    value = value * 256 + octet;
  }
  return value;
}

const HEXTET = /^[0-9a-fA-F]{1,4}$/;

/** RFC 4291 text forms: hextets, one `::`, an optional dotted IPv4 tail. No zone index. */
export function parseIPv6(text: string): bigint | undefined {
  if (text.length === 0 || text.length > 45 || text.includes('%')) return undefined;
  const halves = text.split('::');
  if (halves.length > 2) return undefined;
  const toGroups = (half: string, allowTail: boolean): number[] | undefined => {
    if (half === '') return [];
    const pieces = half.split(':');
    const groups: number[] = [];
    for (let index = 0; index < pieces.length; index += 1) {
      const piece = pieces[index] ?? '';
      if (allowTail && index === pieces.length - 1 && piece.includes('.')) {
        const v4 = parseIPv4(piece);
        if (v4 === undefined) return undefined;
        groups.push(Math.floor(v4 / 65_536), v4 % 65_536);
        continue;
      }
      if (!HEXTET.test(piece)) return undefined;
      groups.push(parseInt(piece, 16));
    }
    return groups;
  };
  const head = toGroups(halves[0] ?? '', halves.length === 1);
  const tail = halves.length === 2 ? toGroups(halves[1] ?? '', true) : [];
  if (head === undefined || tail === undefined) return undefined;
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return undefined;
  const groups = [...head, ...Array<number>(halves.length === 2 ? missing : 0).fill(0), ...tail];
  return groups.reduce((sum, group) => (sum << 16n) | BigInt(group), 0n);
}

/** Parses an IP address literal (IPv6 may come bracketed, as in a URL host). */
export function parseAddress(text: string): ParsedAddress | undefined {
  const v4 = parseIPv4(text);
  if (v4 !== undefined) return { family: 4, value: v4 };
  const bare = text.startsWith('[') && text.endsWith(']') ? text.slice(1, -1) : text;
  const v6 = parseIPv6(bare);
  return v6 === undefined ? undefined : { family: 6, value: v6 };
}

function inIPv4Range(value: number, cidr: string): boolean {
  const [base = '', bits = ''] = cidr.split('/');
  const start = parseIPv4(base);
  const prefix = Number(bits);
  if (start === undefined) throw new Error(`bad range ${cidr}`);
  const size = 2 ** (32 - prefix);
  return value >= start && value < start + size;
}

function inIPv6Range(value: bigint, cidr: string): boolean {
  const [base = '', bits = ''] = cidr.split('/');
  const start = parseIPv6(base);
  if (start === undefined) throw new Error(`bad range ${cidr}`);
  const shift = BigInt(128 - Number(bits));
  return value >> shift === start >> shift;
}

const MAPPED_PREFIX = 0xffffn << 32n;

function formatIPv4(value: number): string {
  return [24, 16, 8, 0].map((shift) => String(Math.floor(value / 2 ** shift) % 256)).join('.');
}

function formatIPv6(value: bigint): string {
  const groups: string[] = [];
  for (let index = 7; index >= 0; index -= 1) {
    groups.push(((value >> BigInt(index * 16)) & 0xffffn).toString(16));
  }
  return groups.join(':');
}

/** What the guard decided for one address: refused, or allowed with the address to connect to. */
export type AddressVerdict =
  | { readonly allowed: false }
  | { readonly allowed: true; readonly address: string; readonly family: 4 | 6 };

const REFUSED: AddressVerdict = Object.freeze({ allowed: false });

/** Judges one address literal (D-5). An unparseable value is refused. */
export function judgeAddress(text: string): AddressVerdict {
  const parsed = parseAddress(text);
  if (parsed === undefined) return REFUSED;
  if (parsed.family === 4) {
    if (REFUSED_IPV4_RANGES.some((range) => inIPv4Range(parsed.value, range.cidr))) return REFUSED;
    return Object.freeze({ allowed: true, address: formatIPv4(parsed.value), family: 4 });
  }
  // an IPv4-mapped IPv6 address is judged, and pinned, as the IPv4 address it carries
  if (parsed.value >> 32n === MAPPED_PREFIX >> 32n) {
    return judgeAddress(formatIPv4(Number(parsed.value & 0xffffffffn)));
  }
  if (!inIPv6Range(parsed.value, ALLOWED_IPV6_BLOCK)) return REFUSED;
  if (REFUSED_IPV6_RANGES.some((range) => inIPv6Range(parsed.value, range.cidr))) return REFUSED;
  return Object.freeze({ allowed: true, address: formatIPv6(parsed.value), family: 6 });
}
