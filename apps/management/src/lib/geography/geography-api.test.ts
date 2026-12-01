import { createApiClient } from '@fixora/api-client';
import { createDraftStore } from '@fixora/staff-shell';
import { describe, expect, it } from 'vitest';

import type { CommandDeps } from '../commands/command-api';
import { scriptedProvider, testServices } from '../test-services';
import {
  closeServiceRegion,
  openServiceRegion,
  readMarkets,
  renameCommunity,
  renameServiceRegion,
  replaceCoverage,
  updateMarket,
} from './geography-api';

/**
 * The geography calls through the real `@fixora/api-client` and the real session controller over a
 * recording `fetch` that answers with the API's envelopes (FIX-MGMT-002 D-2): the path, method, body
 * and `Idempotency-Key` the server would receive.
 */
const KEY = '55555555-5555-4555-8555-555555555555';
const META = { request_id: KEY, correlation_id: KEY };
const MARKET = '10000000-0000-4000-8000-000000000001';
const REGION = '20000000-0000-4000-8000-000000000001';
const COMMUNITY = '30000000-0000-4000-8000-000000000001';
const BASE = 'https://api.example.test/api/v1/manage';

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ok = (data: unknown): Response => json(200, { data, meta: META });
const problem = (status: number, code: string, details: Record<string, unknown> = {}): Response =>
  json(status, { error: { code, message: 'SERVER PROSE', retryable: false, details } });

const region = (overrides: Record<string, unknown> = {}) => ({
  service_region_id: REGION,
  market_id: MARKET,
  display_name: 'Fixture region',
  status: 'CLOSED',
  coverage_version: 2,
  postal_codes: ['00001'],
  version: 3,
  updated_at: '2026-11-20T10:00:00.000Z',
  ...overrides,
});

async function setup(responses: Response[]) {
  const parts = testServices(scriptedProvider());
  await parts.session.restore();
  const seen: Seen[] = [];
  const api = createApiClient({
    baseUrl: 'https://api.example.test',
    client: { app: 'management-web', version: 't', buildId: 't' },
    credential: () => 'credential.for.test',
    fetch: (url, init) => {
      seen.push({
        method: init?.method ?? 'GET',
        url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      });
      const next = responses.shift();
      if (next === undefined) throw new Error('no scripted response');
      return Promise.resolve(next);
    },
  });
  const deps: CommandDeps = {
    api,
    session: parts.session,
    drafts: createDraftStore(() => 1),
    sleep: () => Promise.resolve(),
  };
  return { deps, seen };
}

const keyOf = (seen: Seen | undefined): string | undefined =>
  Object.entries(seen?.headers ?? {}).find(
    ([name]) => name.toLowerCase() === 'idempotency-key',
  )?.[1];

describe('the geography calls (FIX-MGMT-002 D-2)', () => {
  it('reads the markets with a GET and no key', async () => {
    const { deps, seen } = await setup([ok({ markets: [] })]);
    expect(await readMarkets(deps)).toEqual({ ok: true, data: { markets: [] }, replayed: false });
    expect(seen.map((s) => [s.method, s.url])).toEqual([['GET', `${BASE}/markets`]]);
    expect(keyOf(seen[0])).toBeUndefined();
  });

  it('every command goes to its route with the version read and the contract fields only', async () => {
    const { deps, seen } = await setup([
      ok({}),
      ok(region()),
      ok(region()),
      ok(region()),
      ok(region()),
      ok({}),
    ]);
    await updateMarket(deps, MARKET, 4, { displayName: 'New name', timeZone: undefined });
    await renameServiceRegion(deps, REGION, 3, 'Renamed');
    await replaceCoverage(deps, REGION, 3, ['00001', '00002']);
    await openServiceRegion(deps, REGION, 3);
    await closeServiceRegion(deps, REGION, 3);
    await renameCommunity(deps, COMMUNITY, 1, 'Community');
    expect(seen.map((s) => [s.method, s.url, s.body])).toEqual([
      ['POST', `${BASE}/markets/${MARKET}`, { expected_version: 4, display_name: 'New name' }],
      [
        'POST',
        `${BASE}/service-regions/${REGION}`,
        { expected_version: 3, display_name: 'Renamed' },
      ],
      [
        'POST',
        `${BASE}/service-regions/${REGION}/coverage`,
        { expected_version: 3, postal_codes: ['00001', '00002'] },
      ],
      ['POST', `${BASE}/service-regions/${REGION}/open`, { expected_version: 3 }],
      ['POST', `${BASE}/service-regions/${REGION}/close`, { expected_version: 3 }],
      [
        'POST',
        `${BASE}/communities/${COMMUNITY}`,
        { expected_version: 1, display_name: 'Community' },
      ],
    ]);
    for (const s of seen) expect(keyOf(s), s.url).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('a time zone change alone sends the zone only', async () => {
    const { deps, seen } = await setup([ok({})]);
    await updateMarket(deps, MARKET, 4, { timeZone: 'America/Chicago' });
    expect(seen[0]?.body).toEqual({ expected_version: 4, time_zone: 'America/Chicago' });
  });

  it('a retry of the same body reuses the key; an edited body gets a new one', async () => {
    const { deps, seen } = await setup([
      problem(400, 'HOME_POSTAL_CODE_COVERED'),
      problem(400, 'HOME_POSTAL_CODE_COVERED'),
      ok(region()),
    ]);
    await replaceCoverage(deps, REGION, 3, ['00001', '00009']);
    await replaceCoverage(deps, REGION, 3, ['00001', '00009']);
    await replaceCoverage(deps, REGION, 3, ['00001']);
    const [first, second, third] = seen.map(keyOf);
    expect(first).toBe(second);
    expect(third).not.toBe(first);
  });

  it('a 503 is retried by the runner with the same key, so the change is applied once', async () => {
    const { deps, seen } = await setup([
      json(503, {
        error: { code: 'DATABASE_UNAVAILABLE', message: 'x', retryable: true, details: {} },
      }),
      ok(region()),
    ]);
    const result = await replaceCoverage(deps, REGION, 3, ['00001']);
    expect(result.ok).toBe(true);
    expect(seen).toHaveLength(2);
    expect(keyOf(seen[0])).toBe(keyOf(seen[1]));
  });

  it('replacing and re-applying keep separate keys', async () => {
    const { deps, seen } = await setup([
      problem(409, 'HOME_POSTAL_CODE_COVERED'),
      problem(409, 'HOME_POSTAL_CODE_COVERED'),
    ]);
    await replaceCoverage(deps, REGION, 3, ['00001']);
    await replaceCoverage(deps, REGION, 3, ['00001'], 'reapply');
    expect(keyOf(seen[0])).not.toBe(keyOf(seen[1]));
  });

  it('a command that succeeded forgets its key: the same body sent again later is a new request', async () => {
    const { deps, seen } = await setup([ok(region()), ok(region())]);
    await replaceCoverage(deps, REGION, 3, ['00001']);
    await replaceCoverage(deps, REGION, 3, ['00001']);
    expect(keyOf(seen[0])).not.toBe(keyOf(seen[1]));
  });

  it('a version conflict is one request, a refusal that reads again, never resent', async () => {
    const { deps, seen } = await setup([problem(409, 'VERSION_CONFLICT', { current_version: 5 })]);
    const result = await renameServiceRegion(deps, REGION, 3, 'Renamed');
    expect(result).toMatchObject({ ok: false, refusal: { id: 'conflict', effect: 'refetch' } });
    expect(seen).toHaveLength(1);
  });

  it('a ZIP of another region is refused and kept', async () => {
    const { deps } = await setup([problem(409, 'HOME_POSTAL_CODE_COVERED')]);
    expect(await replaceCoverage(deps, REGION, 3, ['00009'])).toMatchObject({
      ok: false,
      refusal: { id: 'postal_code_covered', effect: 'keep' },
    });
  });
});
