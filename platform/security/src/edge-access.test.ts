import type { webcrypto } from 'node:crypto';

import { ConfigError } from '@fixora/platform-config';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import {
  CLOCK_TOLERANCE_SECONDS,
  CLOUDFLARE_ACCESS_HEADER,
  KEYS_MAX_AGE_MS,
  KEYS_EMPTY_RETRY_MS,
  KEYS_MIN_REFETCH_MS,
  MAX_KEYS,
  MAX_ASSERTION_LENGTH,
  createCloudflareAccessVerifier,
  createMisconfigurationLog,
  createRefusalLog,
  dropHeldStaffEdgeAccessGuard,
  REFUSAL_LOG_INTERVAL_MS,
  createStaffEdgeAccessGuard,
  heldStaffEdgeAccessGuard,
  staffEdgeAccessSettingsFrom,
} from './edge-access.js';

type CryptoKey = webcrypto.CryptoKey;

const TEAM = 'fixture-team.cloudflareaccess.com';
const ISSUER = `https://${TEAM}`;
const AUDIENCE = 'a'.repeat(64);
const OTHER_AUDIENCE = 'b'.repeat(64);
const NOW = Date.UTC(2026, 11, 2, 12, 0, 0);
const SECONDS = NOW / 1000;
const RSA = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } as const;

interface Signer {
  readonly kid: string;
  readonly jwk: Record<string, unknown>;
  readonly privateKey: CryptoKey;
}

async function signer(kid: string): Promise<Signer> {
  const pair = await crypto.subtle.generateKey(
    { ...RSA, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    true,
    ['sign', 'verify'],
  );
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  return { kid, jwk: { ...jwk, kid, alg: 'RS256', use: 'sig' }, privateKey: pair.privateKey };
}

const b64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');

const CLAIMS = {
  iss: ISSUER,
  aud: [AUDIENCE],
  exp: SECONDS + 600,
  iat: SECONDS - 5,
  nbf: SECONDS - 5,
  email: 'staff@example.test',
  sub: 'fixture-subject',
};

async function assertion(
  by: Signer,
  claims: Record<string, unknown> = CLAIMS,
  header: Record<string, unknown> = {},
): Promise<string> {
  const signed = `${b64({ alg: 'RS256', kid: by.kid, typ: 'JWT', ...header })}.${b64(claims)}`;
  const signature = await crypto.subtle.sign(RSA, by.privateKey, Buffer.from(signed));
  return `${signed}.${Buffer.from(signature).toString('base64url')}`;
}

let first: Signer;
let second: Signer;
let stranger: Signer;

beforeAll(async () => {
  [first, second, stranger] = await Promise.all([signer('k1'), signer('k2'), signer('k1')]);
});

/** A key endpoint that answers the listed signers' public keys and records each call. */
function endpoint(signers: () => readonly Signer[]) {
  const calls: string[] = [];
  const fetchImpl = vi.fn((input: string | URL | Request, init?: RequestInit) => {
    calls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    expect(init?.redirect).toBe('error');
    return Promise.resolve(Response.json({ keys: signers().map((s) => s.jwk) }));
  });
  return { calls, fetch: fetchImpl as unknown as typeof fetch };
}

function verifierWith(signers: () => readonly Signer[], clock = { at: NOW }) {
  const keys = endpoint(signers);
  const verifier = createCloudflareAccessVerifier({
    teamDomain: TEAM,
    audience: AUDIENCE,
    fetch: keys.fetch,
    now: () => clock.at,
  });
  return { verifier, keys, clock };
}

describe('the Cloudflare Access assertion check (FIX-SEC-005 Part 3; ADR-0015 decision 2)', () => {
  it('allows an assertion signed by a published key, issued by the team for this application, in its window', async () => {
    const { verifier, keys } = verifierWith(() => [first]);
    expect(verifier.header).toBe(CLOUDFLARE_ACCESS_HEADER);
    expect(await verifier.verify(await assertion(first))).toEqual({ kind: 'allowed' });
    expect(await verifier.verify(await assertion(first, { ...CLAIMS, aud: AUDIENCE }))).toEqual({
      kind: 'allowed',
    });
    // the keys are read once, from the team's own endpoint
    expect(keys.calls).toEqual([`${ISSUER}/cdn-cgi/access/certs`]);
  });

  it('refuses a request with no assertion without reading any key (P3-B1)', async () => {
    const { verifier, keys } = verifierWith(() => [first]);
    for (const none of [undefined, null, '']) {
      expect(await verifier.verify(none)).toEqual({ kind: 'refused', reason: 'missing' });
    }
    expect(keys.calls).toEqual([]);
  });

  it('refuses an assertion signed by a key the team does not publish, even under a published key id (P3-B2)', async () => {
    const { verifier } = verifierWith(() => [first]);
    expect(await verifier.verify(await assertion(stranger))).toEqual({
      kind: 'refused',
      reason: 'signature',
    });
    // a changed claim under the original signature
    const [head, , signature] = (await assertion(first)).split('.');
    const forged = `${head ?? ''}.${b64({ ...CLAIMS, email: 'other@example.test' })}.${signature ?? ''}`;
    expect(await verifier.verify(forged)).toEqual({ kind: 'refused', reason: 'signature' });
  });

  it('accepts RS256 only: an unsigned or symmetric assertion is refused before any key is used (P3-B3)', async () => {
    const { verifier, keys } = verifierWith(() => [first]);
    const none = `${b64({ alg: 'none', kid: 'k1' })}.${b64(CLAIMS)}.AA`;
    const hmac = `${b64({ alg: 'HS256', kid: 'k1' })}.${b64(CLAIMS)}.AA`;
    for (const bad of [none, hmac, await assertion(first, CLAIMS, { alg: 'RS512' })]) {
      expect(await verifier.verify(bad)).toEqual({ kind: 'refused', reason: 'algorithm' });
    }
    expect(keys.calls).toEqual([]);
  });

  it("refuses another team's or another application's assertion (P3-B4, P3-B5)", async () => {
    const { verifier } = verifierWith(() => [first]);
    expect(
      await verifier.verify(
        await assertion(first, { ...CLAIMS, iss: 'https://other.cloudflareaccess.com' }),
      ),
    ).toEqual({ kind: 'refused', reason: 'issuer' });
    for (const aud of [[OTHER_AUDIENCE], OTHER_AUDIENCE, [], undefined, `${AUDIENCE}x`]) {
      expect(await verifier.verify(await assertion(first, { ...CLAIMS, aud }))).toEqual({
        kind: 'refused',
        reason: 'audience',
      });
    }
  });

  it('holds the assertion to its own window, with a minute of clock difference (P3-B6)', async () => {
    const { verifier } = verifierWith(() => [first]);
    const at = (claims: Record<string, unknown>) =>
      assertion(first, { ...CLAIMS, ...claims }).then((a) => verifier.verify(a));
    expect(await at({ exp: SECONDS - CLOCK_TOLERANCE_SECONDS + 1 })).toEqual({ kind: 'allowed' });
    expect(await at({ exp: SECONDS - CLOCK_TOLERANCE_SECONDS })).toEqual({
      kind: 'refused',
      reason: 'expired',
    });
    expect(await at({ nbf: SECONDS + CLOCK_TOLERANCE_SECONDS })).toEqual({ kind: 'allowed' });
    expect(await at({ nbf: SECONDS + CLOCK_TOLERANCE_SECONDS + 1 })).toEqual({
      kind: 'refused',
      reason: 'not_yet_valid',
    });
    expect(await at({ iat: SECONDS + 3600 })).toEqual({ kind: 'refused', reason: 'not_yet_valid' });
    for (const exp of [undefined, 'soon', -1, Number.NaN]) {
      expect(await at({ exp })).toEqual({ kind: 'refused', reason: 'malformed' });
    }
  });

  it('refuses what is not an assertion at all, never throwing', async () => {
    const { verifier } = verifierWith(() => [first]);
    const good = await assertion(first);
    const bad = [
      'x',
      'a.b',
      'a.b.c.d',
      `${good}.`,
      '..',
      `${b64([1])}.${b64(CLAIMS)}.AA`,
      `${b64({ alg: 'RS256' })}.${b64(CLAIMS)}.AA`,
      `${b64({ alg: 'RS256', kid: 'k1' })}.not json.AA`,
      `${b64({ alg: 'RS256', kid: 'k1' })}.${b64(CLAIMS)}.***`,
      'a'.repeat(MAX_ASSERTION_LENGTH + 1),
    ];
    for (const value of bad) {
      expect(await verifier.verify(value), value.slice(0, 20)).toEqual({
        kind: 'refused',
        reason: 'malformed',
      });
    }
  });

  it('reads the keys again for a key id it does not hold, at most once a minute; a rotated key is then accepted', async () => {
    let published: readonly Signer[] = [first];
    const { verifier, keys, clock } = verifierWith(() => published);
    expect(await verifier.verify(await assertion(first))).toEqual({ kind: 'allowed' });
    published = [first, second];
    // within the minute: not read again, so the new key is unknown
    expect(await verifier.verify(await assertion(second))).toEqual({
      kind: 'refused',
      reason: 'unknown_key',
    });
    expect(keys.calls).toHaveLength(1);
    clock.at += KEYS_MIN_REFETCH_MS;
    expect(await verifier.verify(await assertion(second))).toEqual({ kind: 'allowed' });
    expect(keys.calls).toHaveLength(2);
    // a flood of unknown key ids does not become a flood of reads
    const unknown = await assertion({ ...second, kid: 'k9' });
    await Promise.all(Array.from({ length: 20 }, () => verifier.verify(unknown)));
    expect(keys.calls).toHaveLength(2);
    // after an hour the keys are read again, and a key no longer published is no longer accepted
    published = [second];
    clock.at += KEYS_MAX_AGE_MS;
    expect(
      await verifier.verify(await assertion(first, { ...CLAIMS, exp: clock.at / 1000 + 600 })),
    ).toEqual({ kind: 'refused', reason: 'unknown_key' });
    expect(keys.calls).toHaveLength(3);
  });

  it('a cold start answers its first requests together: every request that needs keys waits for the one read in flight', async () => {
    let release: (() => void) | undefined;
    const calls: string[] = [];
    const slow = ((input: string) => {
      calls.push(input);
      return new Promise<Response>((resolve) => {
        release = () => {
          resolve(Response.json({ keys: [first.jwk] }));
        };
      });
    }) as unknown as typeof fetch;
    const verifier = createCloudflareAccessVerifier({
      teamDomain: TEAM,
      audience: AUDIENCE,
      fetch: slow,
      now: () => NOW,
    });
    const token = await assertion(first);
    const verdicts = Promise.all(Array.from({ length: 6 }, () => verifier.verify(token)));
    await vi.waitFor(() => {
      expect(release).toBeDefined();
    });
    release?.();
    expect(await verdicts).toEqual(Array.from({ length: 6 }, () => ({ kind: 'allowed' })));
    expect(calls).toHaveLength(1);
  });

  it('a failed first read is tried again after five seconds, not a minute', async () => {
    let up = false;
    const calls: string[] = [];
    const flaky = ((input: string) => {
      calls.push(input);
      return Promise.resolve(
        up ? Response.json({ keys: [first.jwk] }) : new Response('no', { status: 502 }),
      );
    }) as unknown as typeof fetch;
    const clock = { at: NOW };
    const verifier = createCloudflareAccessVerifier({
      teamDomain: TEAM,
      audience: AUDIENCE,
      fetch: flaky,
      now: () => clock.at,
    });
    const token = await assertion(first);
    expect(await verifier.verify(token)).toEqual({ kind: 'refused', reason: 'keys_unavailable' });
    up = true;
    expect(await verifier.verify(token)).toEqual({ kind: 'refused', reason: 'keys_unavailable' });
    expect(calls).toHaveLength(1);
    clock.at += KEYS_EMPTY_RETRY_MS;
    expect(await verifier.verify(token)).toEqual({ kind: 'allowed' });
    expect(calls).toHaveLength(2);
  });

  it('holds only signing keys published as RSA for RS256, and no more than the bound', async () => {
    const extra = await Promise.all(
      Array.from({ length: MAX_KEYS }, (_, index) => signer(`pad-${String(index)}`)),
    );
    const variants: Record<string, unknown>[] = [
      { ...first.jwk, kid: 'enc', use: 'enc' },
      { ...first.jwk, kid: 'ps', alg: 'PS256' },
      { ...first.jwk, kid: 'ec', kty: 'EC' },
      ...extra.map((s) => s.jwk),
      { ...first.jwk },
    ];
    const verifier = createCloudflareAccessVerifier({
      teamDomain: TEAM,
      audience: AUDIENCE,
      fetch: () => Promise.resolve(Response.json({ keys: variants })),
      now: () => NOW,
    });
    for (const kid of ['enc', 'ps', 'ec']) {
      expect(await verifier.verify(await assertion({ ...first, kid }))).toEqual({
        kind: 'refused',
        reason: 'unknown_key',
      });
    }
    // the key listed after the bound is not held
    expect(await verifier.verify(await assertion(first))).toEqual({
      kind: 'refused',
      reason: 'unknown_key',
    });
    const held = extra[0];
    if (held === undefined) throw new Error('fixture');
    expect(await verifier.verify(await assertion(held))).toEqual({ kind: 'allowed' });
  });

  it('with no key ever read the answer is keys_unavailable; keys already held stay in use through an outage', async () => {
    let up = false;
    const fetchImpl = vi.fn(() =>
      up
        ? Promise.resolve(Response.json({ keys: [first.jwk] }))
        : Promise.reject(new Error('network down: SERVER PROSE')),
    ) as unknown as typeof fetch;
    const clock = { at: NOW };
    const verifier = createCloudflareAccessVerifier({
      teamDomain: TEAM,
      audience: AUDIENCE,
      fetch: fetchImpl,
      now: () => clock.at,
    });
    const good = await assertion(first, { ...CLAIMS, exp: SECONDS + 3 * 3600 });
    expect(await verifier.verify(good)).toEqual({ kind: 'refused', reason: 'keys_unavailable' });
    up = true;
    clock.at += KEYS_MIN_REFETCH_MS;
    expect(await verifier.verify(good)).toEqual({ kind: 'allowed' });
    up = false;
    clock.at += KEYS_MAX_AGE_MS;
    expect(await verifier.verify(good)).toEqual({ kind: 'allowed' });
  });

  it('an answer with no usable key never replaces keys that are held', async () => {
    let body: unknown = { keys: [first.jwk] };
    const clock = { at: NOW };
    const verifier = createCloudflareAccessVerifier({
      teamDomain: TEAM,
      audience: AUDIENCE,
      fetch: () => Promise.resolve(Response.json(body)),
      now: () => clock.at,
    });
    const good = await assertion(first, { ...CLAIMS, exp: SECONDS + 6 * 3600 });
    expect(await verifier.verify(good)).toEqual({ kind: 'allowed' });
    for (const empty of [{}, { keys: [] }, { keys: [{ kid: 'k1', kty: 'oct', k: 'AA' }] }, null]) {
      body = empty;
      clock.at += KEYS_MAX_AGE_MS;
      expect(await verifier.verify(good)).toEqual({ kind: 'allowed' });
    }
  });

  it('refuses to be built for a domain that is not a team domain or an audience that is not a tag', () => {
    const bad = [
      'example.com',
      'team.cloudflareaccess.com.evil.test',
      'evil.test/x.cloudflareaccess.com',
      'a.b.cloudflareaccess.com',
      'https://team.cloudflareaccess.com',
      'TEAM.cloudflareaccess.com',
      '',
    ];
    for (const teamDomain of bad) {
      expect(() => createCloudflareAccessVerifier({ teamDomain, audience: AUDIENCE })).toThrow(
        'teamDomain',
      );
    }
    for (const audience of ['', 'abc', 'A'.repeat(64), 'a'.repeat(65)]) {
      expect(() => createCloudflareAccessVerifier({ teamDomain: TEAM, audience })).toThrow(
        'audience',
      );
    }
  });
});

describe('the staff edge access settings (P3-D2)', () => {
  const KEYS = { STAFF_EDGE_ACCESS_TEAM_DOMAIN: TEAM, STAFF_EDGE_ACCESS_AUDIENCE: AUDIENCE };
  const LOCAL = { appEnv: 'development', deployed: false } as const;

  it('verifies wherever both keys are set', () => {
    for (const context of [
      LOCAL,
      { appEnv: 'development', deployed: true },
      { appEnv: 'staging', deployed: true },
      { appEnv: 'production', deployed: true },
    ] as const) {
      expect(staffEdgeAccessSettingsFrom(KEYS, context)).toEqual({
        mode: 'verify',
        teamDomain: TEAM,
        audience: AUDIENCE,
      });
    }
  });

  it('is open only on a local machine in Development; every deployed service and every other environment is closed (P3-B7)', () => {
    expect(staffEdgeAccessSettingsFrom({}, LOCAL)).toEqual({ mode: 'open' });
    expect(
      staffEdgeAccessSettingsFrom(
        { STAFF_EDGE_ACCESS_TEAM_DOMAIN: '', STAFF_EDGE_ACCESS_AUDIENCE: '' },
        LOCAL,
      ),
    ).toEqual({ mode: 'open' });
    for (const context of [
      { appEnv: 'development', deployed: true },
      { appEnv: 'staging', deployed: false },
      { appEnv: 'staging', deployed: true },
      { appEnv: 'production', deployed: false },
      { appEnv: 'production', deployed: true },
    ] as const) {
      expect(staffEdgeAccessSettingsFrom({}, context)).toEqual({ mode: 'closed' });
    }
  });

  it('refuses one key without the other and a value that is not well formed, naming keys and never values', () => {
    expect(() =>
      staffEdgeAccessSettingsFrom({ STAFF_EDGE_ACCESS_TEAM_DOMAIN: TEAM }, LOCAL),
    ).toThrow('set together');
    expect(() =>
      staffEdgeAccessSettingsFrom({ STAFF_EDGE_ACCESS_AUDIENCE: AUDIENCE }, LOCAL),
    ).toThrow('set together');
    const wrongDomain = () =>
      staffEdgeAccessSettingsFrom({ ...KEYS, STAFF_EDGE_ACCESS_TEAM_DOMAIN: 'evil.test' }, LOCAL);
    expect(wrongDomain).toThrow('STAFF_EDGE_ACCESS_TEAM_DOMAIN');
    expect(wrongDomain).not.toThrow('evil.test');
    const wrongAudience = () =>
      staffEdgeAccessSettingsFrom({ ...KEYS, STAFF_EDGE_ACCESS_AUDIENCE: 'not-a-tag' }, LOCAL);
    expect(wrongAudience).toThrow('STAFF_EDGE_ACCESS_AUDIENCE');
    expect(wrongAudience).not.toThrow('not-a-tag');
  });
});

describe('the request guard (P3-D3)', () => {
  const headersWith = (value?: string): Headers =>
    new Headers(value === undefined ? {} : { [CLOUDFLARE_ACCESS_HEADER]: value });

  it('lets a request with a valid assertion through and answers every other one 403 with no detail', async () => {
    const keys = endpoint(() => [first]);
    const reasons: string[] = [];
    const guard = createStaffEdgeAccessGuard(
      { mode: 'verify', teamDomain: TEAM, audience: AUDIENCE },
      { fetch: keys.fetch, now: () => NOW, onRefused: (reason) => reasons.push(reason) },
    );
    expect(await guard(headersWith(await assertion(first)))).toBeUndefined();
    const stolen = await assertion(stranger);
    for (const headers of [headersWith(), headersWith('x'), headersWith(stolen)]) {
      const answer = await guard(headers);
      expect(answer?.status).toBe(403);
      expect(answer?.headers.get('cache-control')).toBe('no-store');
      expect(await answer?.text()).toBe('Forbidden');
    }
    // the reporter is told a closed reason and nothing of the assertion
    expect(reasons).toEqual(['missing', 'malformed', 'signature']);
  });

  it('answers 503 when no signing key could be read, and 403 for everyone when closed', async () => {
    const down = (() => Promise.reject(new Error('down'))) as unknown as typeof fetch;
    const guard = createStaffEdgeAccessGuard(
      { mode: 'verify', teamDomain: TEAM, audience: AUDIENCE },
      { fetch: down, now: () => NOW },
    );
    expect((await guard(headersWith(await assertion(first))))?.status).toBe(503);
    const reasons: string[] = [];
    const closed = createStaffEdgeAccessGuard(
      { mode: 'closed' },
      { onRefused: (reason) => reasons.push(reason) },
    );
    expect((await closed(headersWith(await assertion(first))))?.status).toBe(403);
    expect(reasons).toEqual(['not_configured']);
    expect(await createStaffEdgeAccessGuard({ mode: 'open' })(headersWith())).toBeUndefined();
  });

  it('a reporter that throws changes no answer', async () => {
    const guard = createStaffEdgeAccessGuard(
      { mode: 'closed' },
      {
        onRefused: () => {
          throw new Error('reporter');
        },
      },
    );
    expect((await guard(headersWith()))?.status).toBe(403);
  });

  it('a guard that could not be built: the line names class and settings, never the text, once in ten seconds', () => {
    const lines: string[] = [];
    let at = 1_000;
    const log = createMisconfigurationLog(
      'test-web',
      (line) => lines.push(line),
      () => at,
    );
    const planted = 'planted sentence';
    log(Object.assign(new Error(planted), { code: planted, note: planted }));
    log(new Error(planted));
    at += REFUSAL_LOG_INTERVAL_MS;
    log(
      new ConfigError([
        {
          code: 'CONFIG_MISSING',
          section: 'staff_edge_access',
          key: 'STAFF_EDGE_ACCESS_AUDIENCE',
          message: planted,
          owner: 'test',
        },
      ]),
    );
    at += REFUSAL_LOG_INTERVAL_MS;
    log(planted);
    const same = { level: 'error', event: 'staff_edge_access_misconfigured', service: 'test-web' };
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([
      { ...same, error_class: 'Error' },
      {
        ...same,
        error_class: 'ConfigError',
        config_findings: ['CONFIG_MISSING STAFF_EDGE_ACCESS_AUDIENCE'],
      },
      { ...same, error_class: 'NotAnError' },
    ]);
  });

  it('holds one guard per application for the process; a build that throws is not kept', () => {
    const name = `test-app-${String(Math.floor(Math.random() * 1e6))}`;
    expect(() =>
      heldStaffEdgeAccessGuard(name, () => {
        throw new Error('misconfigured');
      }),
    ).toThrow('misconfigured');
    const built = createStaffEdgeAccessGuard({ mode: 'open' });
    expect(heldStaffEdgeAccessGuard(name, () => built)).toBe(built);
    expect(
      heldStaffEdgeAccessGuard(name, () => {
        throw new Error('built twice');
      }),
    ).toBe(built);
    expect(() => heldStaffEdgeAccessGuard('Not A Name', () => built)).toThrow('short name');
    dropHeldStaffEdgeAccessGuard(name);
    const again = createStaffEdgeAccessGuard({ mode: 'closed' });
    expect(heldStaffEdgeAccessGuard(name, () => again)).toBe(again);
  });

  it('logs one line per reason every ten seconds with the number of requests it stands for, and nothing of a request', () => {
    const lines: string[] = [];
    let at = NOW;
    const log = createRefusalLog(
      'management-web',
      (line) => lines.push(line),
      () => at,
    );
    for (let i = 0; i < 50; i += 1) log('missing');
    log('signature');
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([
      {
        level: 'warn',
        event: 'staff_edge_access_refused',
        service: 'management-web',
        reason: 'missing',
        requests: 1,
      },
      {
        level: 'warn',
        event: 'staff_edge_access_refused',
        service: 'management-web',
        reason: 'signature',
        requests: 1,
      },
    ]);
    at += REFUSAL_LOG_INTERVAL_MS;
    log('missing');
    expect(JSON.parse(lines[2] ?? '{}')).toMatchObject({ reason: 'missing', requests: 50 });
  });
});
