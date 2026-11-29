import { describe, expect, test } from 'vitest';

import {
  REFUSED_IPV4_RANGES,
  REFUSED_IPV6_RANGES,
  judgeAddress,
  parseIPv4,
  parseIPv6,
} from './addresses.js';

/**
 * FIX-ECO-006 plan D-5: the exact refused list, one test per range (first, last and a middle address
 * of every IPv4 range, the same addresses carried in an IPv4-mapped IPv6 address, and one address of
 * every refused IPv6 range), plus the addresses next to each boundary that must pass.
 */
const IPV4_CASES: readonly (readonly [string, readonly string[]])[] = [
  ['0.0.0.0/8', ['0.0.0.0', '0.1.2.3', '0.255.255.255']],
  ['10.0.0.0/8', ['10.0.0.0', '10.20.30.40', '10.255.255.255']],
  ['100.64.0.0/10', ['100.64.0.0', '100.100.1.1', '100.127.255.255']],
  ['127.0.0.0/8', ['127.0.0.0', '127.0.0.1', '127.255.255.255']],
  ['169.254.0.0/16', ['169.254.0.0', '169.254.169.254', '169.254.255.255']],
  ['172.16.0.0/12', ['172.16.0.0', '172.20.1.1', '172.31.255.255']],
  ['192.0.0.0/24', ['192.0.0.0', '192.0.0.8', '192.0.0.255']],
  ['192.0.2.0/24', ['192.0.2.0', '192.0.2.10', '192.0.2.255']],
  ['192.88.99.0/24', ['192.88.99.0', '192.88.99.1', '192.88.99.255']],
  ['192.168.0.0/16', ['192.168.0.0', '192.168.1.1', '192.168.255.255']],
  ['198.18.0.0/15', ['198.18.0.0', '198.18.200.1', '198.19.255.255']],
  ['198.51.100.0/24', ['198.51.100.0', '198.51.100.7', '198.51.100.255']],
  ['203.0.113.0/24', ['203.0.113.0', '203.0.113.9', '203.0.113.255']],
  ['224.0.0.0/4', ['224.0.0.0', '239.1.2.3', '239.255.255.255']],
  ['240.0.0.0/4', ['240.0.0.0', '250.1.1.1', '255.255.255.255']],
];

const IPV6_REFUSED: readonly (readonly [string, string])[] = [
  ['unspecified ::', '::'],
  ['loopback ::1', '::1'],
  ['unique local fc00::/7 (fc)', 'fc00::1'],
  ['unique local fc00::/7 (fd)', 'fd12:3456:789a::1'],
  ['link-local fe80::/10', 'fe80::1'],
  ['link-local fe80::/10 (upper end)', 'febf:ffff::1'],
  ['site-local fec0::/10', 'fec0::1'],
  ['multicast ff00::/8', 'ff02::1'],
  ['NAT64 64:ff9b::/96', '64:ff9b::808:808'],
  ['discard 100::/64', '100::1'],
  ['IPv4-compatible ::/96', '::808:808'],
  ['outside 2000::/3 (low)', '1fff:ffff::1'],
  ['outside 2000::/3 (high)', '4000::1'],
  ['IETF 2001::/23 (Teredo)', '2001:0:4136:e378::1'],
  ['documentation 2001:db8::/32', '2001:db8::1'],
  ['6to4 2002::/16', '2002:c000:0204::1'],
  ['documentation 3fff::/20', '3fff::1'],
];

const mapped = (v4: string): string => `::ffff:${v4}`;

describe('the refused IPv4 ranges', () => {
  test('the table is the plan list, in order', () => {
    expect(REFUSED_IPV4_RANGES.map((range) => range.cidr)).toEqual(
      IPV4_CASES.map(([cidr]) => cidr),
    );
  });

  test.each(IPV4_CASES)(
    '%s is refused, directly and as an IPv4-mapped IPv6 address',
    (_cidr, addresses) => {
      for (const address of addresses) {
        expect(judgeAddress(address), address).toEqual({ allowed: false });
        expect(judgeAddress(mapped(address)), mapped(address)).toEqual({ allowed: false });
        expect(judgeAddress(`[${mapped(address)}]`), `[${mapped(address)}]`).toEqual({
          allowed: false,
        });
      }
    },
  );

  test('the neighbours of each boundary pass', () => {
    for (const address of [
      '1.0.0.0',
      '9.255.255.255',
      '11.0.0.0',
      '100.63.255.255',
      '100.128.0.0',
      '126.255.255.255',
      '128.0.0.0',
      '169.253.255.255',
      '169.255.0.0',
      '172.15.255.255',
      '172.32.0.0',
      '192.0.1.0',
      '192.0.3.0',
      '192.167.255.255',
      '192.169.0.0',
      '198.17.255.255',
      '198.20.0.0',
      '203.0.112.255',
      '203.0.114.0',
      '223.255.255.255',
      '8.8.8.8',
    ]) {
      expect(judgeAddress(address), address).toEqual({ allowed: true, address, family: 4 });
    }
  });

  test('an IPv4-mapped public address passes and is pinned as the IPv4 address it carries', () => {
    expect(judgeAddress('::ffff:8.8.8.8')).toEqual({
      allowed: true,
      address: '8.8.8.8',
      family: 4,
    });
    expect(judgeAddress('::ffff:808:808')).toEqual({
      allowed: true,
      address: '8.8.8.8',
      family: 4,
    });
  });
});

describe('the refused IPv6 ranges', () => {
  test('the table inside 2000::/3 is the plan list', () => {
    expect(REFUSED_IPV6_RANGES.map((range) => range.cidr)).toEqual([
      '2001::/23',
      '2001:db8::/32',
      '2002::/16',
      '3fff::/20',
    ]);
  });

  test.each(IPV6_REFUSED)('%s is refused', (_name, address) => {
    expect(judgeAddress(address)).toEqual({ allowed: false });
    expect(judgeAddress(`[${address}]`)).toEqual({ allowed: false });
  });

  test('global unicast passes and is pinned in its full form', () => {
    expect(judgeAddress('2606:4700:4700::1111')).toEqual({
      allowed: true,
      address: '2606:4700:4700:0:0:0:0:1111',
      family: 6,
    });
    expect(judgeAddress('2001:200::1').allowed).toBe(true); // just past 2001::/23
  });

  test('a zone index and anything unparseable are refused', () => {
    for (const text of [
      'fe80::1%eth0',
      '2606:4700::1%1',
      '',
      'example.com',
      '1.2.3',
      '01.2.3.4',
      '1.2.3.256',
      ':::',
      '1::2::3',
      '2606:4700:4700:0:0:0:0:1111:1',
    ]) {
      expect(judgeAddress(text), text).toEqual({ allowed: false });
    }
  });
});

describe('the parsers', () => {
  test('IPv4 is strict dotted-quad decimal', () => {
    expect(parseIPv4('255.255.255.255')).toBe(4_294_967_295);
    expect(parseIPv4('0x7f.0.0.1')).toBeUndefined();
    expect(parseIPv4('127.1')).toBeUndefined();
  });

  test('IPv6 accepts the compressed and dotted forms', () => {
    expect(parseIPv6('::')).toBe(0n);
    expect(parseIPv6('::1')).toBe(1n);
    expect(parseIPv6('::ffff:1.2.3.4')).toBe((0xffffn << 32n) | 0x01020304n);
    expect(parseIPv6('1:2:3:4:5:6:7:8')).toBeDefined();
    expect(parseIPv6('1:2:3:4:5:6:7')).toBeUndefined();
  });
});
