import { describe, expect, test } from 'vitest';

import {
  type DestinationResolver,
  checkDestination,
  checkEndpoint,
  isPermittedHostName,
} from './guard.js';

/** FIX-ECO-006 plan D-4: the URL and host-name rules, the resolution rule and the pin. */
const PUBLIC: DestinationResolver = () =>
  Promise.resolve([{ address: '93.184.216.34', family: 4 }]);
const resolving =
  (...addresses: string[]): DestinationResolver =>
  () =>
    Promise.resolve(
      addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
    );
const lookups: string[] = [];
const counting: DestinationResolver = (hostname) => {
  lookups.push(hostname);
  return PUBLIC(hostname);
};

describe('checkDestination', () => {
  test('an https URL on the default port resolving to a public address passes and is pinned', async () => {
    const result = await checkDestination('https://hooks.partner.co/fixora/v1', PUBLIC);
    expect(result).toEqual({
      ok: true,
      destination: {
        hostname: 'hooks.partner.co',
        address: '93.184.216.34',
        family: 4,
        port: 443,
        path: '/fixora/v1',
      },
    });
    expect((await checkDestination('https://hooks.partner.co:443/x', PUBLIC)).ok).toBe(true);
    const dotted = await checkDestination('https://Hooks.Partner.CO./x', PUBLIC);
    expect(dotted.ok && dotted.destination.hostname).toBe('hooks.partner.co');
  });

  test('a scheme other than https is refused before any lookup', async () => {
    lookups.length = 0;
    for (const url of [
      'http://hooks.partner.co/x',
      'ftp://hooks.partner.co/x',
      'wss://hooks.partner.co/',
      'not a url',
      '',
    ]) {
      expect(await checkDestination(url, counting), url).toEqual({ ok: false, refusal: 'SCHEME' });
    }
    expect(lookups).toEqual([]);
  });

  test('user information, a query or a fragment is refused', async () => {
    expect(await checkDestination('https://user:pw@hooks.partner.co/', PUBLIC)).toEqual({
      ok: false,
      refusal: 'CREDENTIALS',
    });
    expect(await checkDestination('https://token@hooks.partner.co/', PUBLIC)).toEqual({
      ok: false,
      refusal: 'CREDENTIALS',
    });
    expect(await checkDestination('https://hooks.partner.co/?k=v', PUBLIC)).toEqual({
      ok: false,
      refusal: 'QUERY',
    });
    expect(await checkDestination('https://hooks.partner.co/?', PUBLIC)).toEqual({
      ok: false,
      refusal: 'QUERY',
    });
    expect(await checkDestination('https://hooks.partner.co/#f', PUBLIC)).toEqual({
      ok: false,
      refusal: 'QUERY',
    });
  });

  test('any explicit port other than 443 is refused', async () => {
    for (const port of ['8443', '80', '444', '1', '65535', '0']) {
      expect(await checkDestination(`https://hooks.partner.co:${port}/`, PUBLIC), port).toEqual({
        ok: false,
        refusal: 'PORT',
      });
    }
  });

  test('refused host names are refused before resolution', async () => {
    lookups.length = 0;
    for (const host of [
      'localhost',
      'api.localhost',
      'fixora-api',
      'fixora-worker',
      'postgres',
      'fixora-api.railway.internal',
      'redis.railway.internal',
      'metadata.google.internal',
      'printer.local',
      'box.localdomain',
      'nas.home.arpa',
      'x.invalid',
      'x.test',
      'x.example',
      'x.onion',
    ]) {
      expect(await checkDestination(`https://${host}/hook`, counting), host).toEqual({
        ok: false,
        refusal: 'HOST_NAME',
      });
    }
    expect(lookups).toEqual([]);
  });

  test('an address literal is judged directly, without a lookup, in every URL spelling', async () => {
    lookups.length = 0;
    for (const url of [
      'https://127.0.0.1/',
      'https://169.254.169.254/latest/meta-data',
      'https://[::1]/',
      'https://[::ffff:127.0.0.1]/',
      'https://[::ffff:10.0.0.1]/',
      'https://[fd00::1]/',
      'https://0x7f000001/',
      'https://2130706433/',
      'https://017700000001/',
      'https://127.1/',
      'https://0/',
    ]) {
      expect(await checkDestination(url, counting), url).toEqual({ ok: false, refusal: 'ADDRESS' });
    }
    expect(lookups).toEqual([]);
    expect(await checkDestination('https://8.8.8.8/x', counting)).toMatchObject({
      ok: true,
      destination: { address: '8.8.8.8' },
    });
  });

  test('a name that resolves to a refused address is refused; one refused answer among several refuses it', async () => {
    expect(await checkDestination('https://evil.partner.co/', resolving('10.0.0.5'))).toEqual({
      ok: false,
      refusal: 'ADDRESS',
    });
    expect(
      await checkDestination('https://evil.partner.co/', resolving('::ffff:169.254.169.254')),
    ).toEqual({ ok: false, refusal: 'ADDRESS' });
    expect(
      await checkDestination('https://evil.partner.co/', resolving('93.184.216.34', '127.0.0.1')),
    ).toEqual({ ok: false, refusal: 'ADDRESS' });
    expect(
      await checkDestination('https://evil.partner.co/', resolving('2606:4700::1', 'fe80::1')),
    ).toEqual({ ok: false, refusal: 'ADDRESS' });
  });

  test('a lookup that fails or answers nothing is refused', async () => {
    expect(
      await checkDestination('https://gone.partner.co/', () =>
        Promise.reject(new Error('ENOTFOUND')),
      ),
    ).toEqual({ ok: false, refusal: 'RESOLUTION' });
    expect(await checkDestination('https://gone.partner.co/', () => Promise.resolve([]))).toEqual({
      ok: false,
      refusal: 'RESOLUTION',
    });
    expect(
      await checkDestination('https://gone.partner.co/', () =>
        Promise.resolve([{ nope: 1 }] as never),
      ),
    ).toEqual({ ok: false, refusal: 'RESOLUTION' });
  });

  test('a refusal never repeats the URL, the host or the address', async () => {
    const result = await checkDestination(
      'https://secret-host.partner.co/token-in-path',
      resolving('10.1.2.3'),
    );
    expect(JSON.stringify(result)).not.toMatch(/secret-host|token-in-path|10\.1\.2\.3/);
  });
});

describe('checkEndpoint (the registration check)', () => {
  test('runs the same guard', async () => {
    expect(await checkEndpoint('https://hooks.partner.co/x', PUBLIC)).toEqual({ ok: true });
    expect(await checkEndpoint('http://hooks.partner.co/x', PUBLIC)).toEqual({
      ok: false,
      refusal: 'SCHEME',
    });
    expect(await checkEndpoint('https://hooks.partner.co/x', resolving('192.168.1.1'))).toEqual({
      ok: false,
      refusal: 'ADDRESS',
    });
  });
});

describe('isPermittedHostName', () => {
  test('refuses malformed labels and digit-only names', () => {
    for (const host of ['-a.co', 'a-.co', 'a..co', `${'a'.repeat(64)}.co`, '1.2.3.4.5', 'a_b.co']) {
      expect(isPermittedHostName(host), host).toBe(false);
    }
    expect(isPermittedHostName('xn--bcher-kva.de')).toBe(true);
  });
});
