import { describe, expect, test } from 'vitest';

import { judgeAddress } from './addresses.js';
import { type DestinationResolver, checkDestination } from './guard.js';
import { requestOptions } from './requester.js';

/** Independent review of FIX-ECO-006: adversarial guard cases. */
const lookups: string[] = [];
const resolving =
  (...addresses: string[]): DestinationResolver =>
  (hostname) => {
    lookups.push(hostname);
    return Promise.resolve(
      addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }) as const),
    );
  };
const PUBLIC = resolving('93.184.216.34');

const REFUSED_LITERALS = [
  // IPv4 special ranges
  '0.0.0.0',
  '0.1.2.3',
  '10.0.0.1',
  '10.255.255.255',
  '100.64.0.1',
  '100.127.255.255',
  '127.0.0.1',
  '127.255.255.254',
  '169.254.169.254',
  '172.16.0.1',
  '172.31.255.255',
  '192.0.0.8',
  '192.0.2.1',
  '192.88.99.1',
  '192.168.1.1',
  '198.18.0.1',
  '198.19.255.255',
  '198.51.100.7',
  '203.0.113.9',
  '224.0.0.1',
  '239.255.255.250',
  '240.0.0.1',
  '255.255.255.255',
  // IPv6
  '::',
  '::1',
  'fc00::1',
  'fd12:3456::1',
  'fe80::1',
  'febf::1',
  'fec0::1',
  'ff02::1',
  'ff0e::1',
  '::ffff:127.0.0.1',
  '::ffff:7f00:1',
  '::FFFF:7F00:0001',
  '0:0:0:0:0:ffff:a00:1',
  '::ffff:169.254.169.254',
  '::ffff:a9fe:a9fe',
  '::ffff:0.0.0.0',
  '::ffff:ffff:ffff',
  '64:ff9b::7f00:1',
  '64:ff9b::8.8.8.8',
  '64:ff9b:1::1',
  '2002:7f00:1::1',
  '2002::1',
  '2001:0:4136:e378:8000:63bf:3fff:fdd2',
  '2001::1',
  '2001:db8::1',
  '3fff::1',
  '100::1',
  '::127.0.0.1',
  '::a00:1',
  '::ffff:0:7f00:1',
  '5f00::1',
  '4000::1',
  'fe80::1%eth0',
];

describe('review: every special address is refused', () => {
  test.each(REFUSED_LITERALS)('judgeAddress refuses %s', (literal) => {
    expect(judgeAddress(literal).allowed).toBe(false);
  });
  test('neighbours that are public pass', () => {
    for (const ok of [
      '9.255.255.255',
      '11.0.0.0',
      '100.63.255.255',
      '100.128.0.0',
      '172.15.255.255',
      '172.32.0.0',
      '192.167.255.255',
      '192.169.0.0',
      '223.255.255.255',
      '1.1.1.1',
      '2606:4700::1111',
      '::ffff:8.8.8.8',
      '2001:200::1',
      '2003::1',
    ]) {
      expect(judgeAddress(ok).allowed, ok).toBe(true);
    }
  });
});

describe('review: URL spellings of refused addresses', () => {
  const URLS = [
    'https://2130706433/',
    'https://0x7f000001/',
    'https://017700000001/',
    'https://0x7f.1/',
    'https://127.1/',
    'https://0/',
    'https://0x0/',
    'https://[::ffff:127.0.0.1]/',
    'https://[::ffff:7f00:1]/',
    'https://[0:0:0:0:0:ffff:7f00:1]/',
    'https://[::1]/',
    'https://[::]/',
    'https://[fe80::1]/',
    'https://[64:ff9b::a9fe:a9fe]/',
    'https://[2002:a9fe:a9fe::]/',
    'https://169.254.169.254/',
    'https://169.254.169.254./',
    'https://0251.0376.0251.0376/',
    'https://0xa9.0xfe.0xa9.0xfe/',
    'https://2852039166/',
    'https://%31%32%37.0.0.1/',
    'https://127%2E0%2E0%2E1/',
    'https://１２７.０.０.１/',
    'https://127.0.0.1:443/',
    'HTTPS://127.0.0.1/',
    'https://[::ffff:127.0.0.1]:443/',
    'https://100.64.0.1/',
    'https://255.255.255.255/',
    'https://224.0.0.1/',
  ];
  test.each(URLS)('%s is refused without a lookup', async (url) => {
    lookups.length = 0;
    const result = await checkDestination(url, PUBLIC);
    expect(result.ok, JSON.stringify(result)).toBe(false);
    expect(lookups).toEqual([]);
  });
});

describe('review: host names', () => {
  const NAMES = [
    'https://localhost/',
    'https://localhost./',
    'https://LOCALHOST/',
    'https://foo.localhost/',
    'https://foo.localhost./',
    'https://fixora-api.railway.internal/',
    'https://x.RAILWAY.INTERNAL./',
    'https://metadata.google.internal/',
    'https://metadata/',
    'https://fixora-api/',
    'https://redis/',
    'https://printer.local/',
    'https://a.home.arpa/',
    'https://x.test/',
    'https://ⓛocalhost/',
    'https://localhost。/',
    'https://ｌｏｃａｌｈｏｓｔ/',
    'https://foo。railway。internal/',
    'https://under_score.partner.co/',
    'https://x..partner.co/',
    'https://partner.co../',
  ];
  test.each(NAMES)('%s is refused before resolution', async (url) => {
    lookups.length = 0;
    const result = await checkDestination(url, PUBLIC);
    expect(result.ok, JSON.stringify(result)).toBe(false);
    expect(lookups).toEqual([]);
  });

  test('a punycode IDN host is allowed and resolved in its ASCII form', async () => {
    lookups.length = 0;
    const result = await checkDestination('https://bücher.example.co/', PUBLIC);
    expect(result.ok).toBe(true);
    expect(lookups).toEqual(['xn--bcher-kva.example.co']);
  });
});

describe('review: parsing differentials and URL parts', () => {
  test('userinfo tricks', async () => {
    for (const url of [
      'https://good.partner.co@evil.co/',
      'https://good.partner.co:443@127.0.0.1/',
      'https://:@hooks.partner.co/',
      'https://@hooks.partner.co/',
      'https://a%40b@hooks.partner.co/',
    ]) {
      const result = await checkDestination(url, PUBLIC);
      // empty userinfo is dropped by WHATWG; either refused or the host it names is what is pinned
      if (result.ok) expect(result.destination.hostname, url).toBe('hooks.partner.co');
      else expect(['CREDENTIALS'], url).toContain(result.refusal);
    }
  });

  test('backslash: the host the guard checks is the host the requester connects to', async () => {
    lookups.length = 0;
    const result = await checkDestination('https://hooks.partner.co\\@127.0.0.1/', PUBLIC);
    if (result.ok) {
      expect(result.destination.hostname).toBe('hooks.partner.co');
      const options = requestOptions({
        target: result.destination,
        headers: {},
        body: new Uint8Array(),
        timeoutMs: 1,
        maxResponseBytes: 1,
      });
      expect(options.host).toBe('hooks.partner.co');
      expect(options.servername).toBe('hooks.partner.co');
      expect(options.path.startsWith('/')).toBe(true);
      options.agent.destroy();
    }
  });

  test('ports', async () => {
    for (const [url, ok] of [
      ['https://hooks.partner.co:0/', false],
      ['https://hooks.partner.co:0443/', true],
      ['https://hooks.partner.co:00000443/', true],
      ['https://hooks.partner.co:80/', false],
      ['https://hooks.partner.co:8443/', false],
      ['https://hooks.partner.co:65536/', false],
      ['https://hooks.partner.co:/', true],
      ['https://hooks.partner.co:443abc/', false],
      ['https://hooks.partner.co: 443/', false],
    ] as const) {
      const result = await checkDestination(url, PUBLIC);
      expect(result.ok, url).toBe(ok);
      if (result.ok) expect(result.destination.port).toBe(443);
    }
  });

  test('query and fragment, including empty ones and encoded ones', async () => {
    for (const url of [
      'https://hooks.partner.co/?',
      'https://hooks.partner.co/#',
      'https://hooks.partner.co/a?b#c',
    ]) {
      expect((await checkDestination(url, PUBLIC)).ok, url).toBe(false);
    }
    // an encoded ? stays in the path, which is harmless
    const encoded = await checkDestination('https://hooks.partner.co/a%3Fb', PUBLIC);
    expect(encoded.ok && encoded.destination.path).toBe('/a%3Fb');
  });

  test('CR/LF and tabs cannot reach the path or host header', async () => {
    const result = await checkDestination('https://hooks.partner.co/a\r\nX-Evil: 1', PUBLIC);
    if (result.ok) expect(result.destination.path).not.toMatch(/[\r\n ]/);
  });
});

describe('review: resolution', () => {
  test('a mix of public and private answers is refused, in any order', async () => {
    for (const set of [
      ['93.184.216.34', '10.0.0.1'],
      ['10.0.0.1', '93.184.216.34'],
      ['2606:4700::1', '::1'],
      ['93.184.216.34', '::ffff:127.0.0.1'],
      ['93.184.216.34', 'fd00::1'],
      ['93.184.216.34', 'garbage'],
    ]) {
      expect(
        (await checkDestination('https://hooks.partner.co/', resolving(...set))).ok,
        set.join(),
      ).toBe(false);
    }
  });

  test('an IPv4-mapped public answer is pinned as IPv4', async () => {
    const result = await checkDestination('https://hooks.partner.co/', resolving('::ffff:8.8.8.8'));
    expect(result.ok && result.destination).toMatchObject({ address: '8.8.8.8', family: 4 });
  });

  test('a resolver answer with a forged family cannot change the pinned family', async () => {
    const forged: DestinationResolver = () =>
      Promise.resolve([{ address: '2606:4700::1', family: 4 }]);
    const result = await checkDestination('https://hooks.partner.co/', forged);
    expect(result.ok && result.destination.family).toBe(6);
  });

  test('a resolver throwing a non-error, or answering a non-array, is a refusal', async () => {
    const weird = [
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      (() => Promise.reject('x')) as DestinationResolver,
      (() =>
        Promise.resolve({
          length: 1,
          0: { address: '1.1.1.1' },
        })) as unknown as DestinationResolver,
      (() => Promise.resolve([null])) as unknown as DestinationResolver,
      (() => Promise.resolve([{ address: 1 }])) as unknown as DestinationResolver,
    ];
    for (const resolver of weird) {
      expect((await checkDestination('https://hooks.partner.co/', resolver)).ok).toBe(false);
    }
  });
});
