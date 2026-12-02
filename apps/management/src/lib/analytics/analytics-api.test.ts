import { describe, expect, it } from 'vitest';

import { keyOf, ok, problem, setup } from '../test-api';
import { defineMetric, readAnalytics, readMetric, rebuildProjection } from './analytics-api';

const BASE = '/api/v1/manage/analytics';
const KEY = 'SAFETY_ESCALATIONS';
const PROJECTION = 'OPERATIONAL_EVENT_COUNTS';
const pathOf = (url: string): string => {
  const { pathname, search } = new URL(url);
  return `${pathname}${search}`;
};
const version = (definedAt: string | null) => ({
  definition_version: 1,
  value_kind: 'COUNT',
  numerator_events: ['fixora.diagnosis_ai.safety_escalated'],
  denominator_events: null,
  defined_at: definedAt,
});
const catalog = (definedAt: string | null, state: string | null) => ({
  minimum_group_size: null,
  metrics: [
    {
      metric_key: KEY,
      source: 'INITIAL_DEPLOYMENT_SPECIFICATION_48',
      versions: [version(definedAt)],
    },
  ],
  projections: [
    {
      projection_key: PROJECTION,
      state,
      state_changed_at: state === null ? null : '2026-12-01T00:00:00.000Z',
      version: state === null ? null : 3,
    },
  ],
});
const RECORDED = '2026-12-01T00:00:00.000Z';

describe('the analytics calls (FIX-MGMT-011 D-3)', () => {
  it('the overview reads the list, then the counts that exist, without a key', async () => {
    const { deps, seen } = await setup([
      ok(catalog(RECORDED, 'CURRENT')),
      ok({ projection_key: PROJECTION, state: 'CURRENT', values: [] }),
    ]);
    const read = await readAnalytics(deps);
    expect(read).toMatchObject({ ok: true, data: { boards: [{ projection_key: PROJECTION }] } });
    expect(seen.map((s) => `${s.method} ${pathOf(s.url)}`)).toEqual([
      `GET ${BASE}/catalog`,
      `GET ${BASE}/projections/${PROJECTION}`,
    ]);
    expect(seen.map(keyOf)).toEqual([undefined, undefined]);
  });

  it('counts with no row yet are not asked for; either read failing fails the overview', async () => {
    const none = await setup([ok(catalog(null, null))]);
    expect(await readAnalytics(none.deps)).toMatchObject({ ok: true, data: { boards: [] } });
    expect(none.seen).toHaveLength(1);
    const failing = await setup([
      ok(catalog(RECORDED, 'STALE')),
      problem(404, 'INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND'),
    ]);
    expect(await readAnalytics(failing.deps)).toMatchObject({
      ok: false,
      refusal: { id: 'projection_not_found' },
    });
    const refused = await setup([problem(403, 'AUTH_FORBIDDEN')]);
    expect((await readAnalytics(refused.deps)).ok).toBe(false);
  });

  it('a recorded metric is read with its regions of the same version; no person is read (D-10)', async () => {
    const { deps, seen } = await setup([
      ok(catalog(RECORDED, 'CURRENT')),
      ok({ metric_key: KEY, definition_version: 1, values: [] }),
      ok({ metric_key: KEY, definition_version: 1, regions: [] }),
    ]);
    const read = await readMetric(deps, KEY);
    expect(read).toMatchObject({
      ok: true,
      data: { minimumGroupSize: null, entry: { metric_key: KEY }, metric: { metric_key: KEY } },
    });
    const paths = seen.map((s) => `${s.method} ${pathOf(s.url)}`);
    expect(paths).toEqual([
      `GET ${BASE}/catalog`,
      `GET ${BASE}/metrics/${KEY}`,
      `GET ${BASE}/metrics/${KEY}/geo-density?definition_version=1`,
    ]);
    for (const path of paths) expect(path).not.toMatch(/model-evaluation|user|household/);
  });

  it('nothing is asked about a metric with no recorded version, or about a key the list does not hold (B4)', async () => {
    const unrecorded = await setup([ok(catalog(null, 'CURRENT'))]);
    const read = await readMetric(unrecorded.deps, KEY);
    expect(read).toMatchObject({ ok: true, data: { entry: { metric_key: KEY } } });
    expect(read.ok && read.data.metric).toBeUndefined();
    expect(unrecorded.seen).toHaveLength(1);
    const unlisted = await setup([ok(catalog(RECORDED, 'CURRENT'))]);
    const other = await readMetric(unlisted.deps, 'NOT_LISTED');
    expect(other.ok && other.data.entry).toBeUndefined();
    expect(unlisted.seen).toHaveLength(1);
  });

  it('a first version is recorded without an expected version; a later one names the version read', async () => {
    const first = await setup([ok({ metric_definition: { definition_version: 1 } }, 201)]);
    await defineMetric(first.deps, KEY, undefined, 'Reviewed list');
    expect(first.seen[0]).toMatchObject({ method: 'POST', body: { reason: 'Reviewed list' } });
    expect(pathOf(first.seen[0]?.url ?? '')).toBe(`${BASE}/metrics/${KEY}/versions`);
    expect(first.seen[0]?.body).not.toHaveProperty('expected_version');
    expect(keyOf(first.seen[0] as never)).toBeDefined();
    const later = await setup([ok({ metric_definition: { definition_version: 2 } }, 201)]);
    await defineMetric(later.deps, KEY, 1, 'Reviewed list');
    expect(later.seen[0]?.body).toEqual({ expected_version: 1, reason: 'Reviewed list' });
  });

  it('a rebuild names the version of the counts that was read, and a moved version is read again', async () => {
    const { deps, seen } = await setup([
      ok({ projection: { projection_key: PROJECTION, state: 'REBUILDING', version: 5 } }),
    ]);
    const done = await rebuildProjection(deps, { projection_key: PROJECTION, version: 3 }, 'Why');
    expect(done.ok).toBe(true);
    expect(pathOf(seen[0]?.url ?? '')).toBe(`${BASE}/projections/${PROJECTION}/rebuild`);
    expect(seen[0]?.body).toEqual({ expected_version: 3, reason: 'Why' });
    expect(keyOf(seen[0] as never)).toBeDefined();
    const stale = await setup([problem(409, 'VERSION_CONFLICT', { current_version: 4 })]);
    expect(
      await rebuildProjection(stale.deps, { projection_key: PROJECTION, version: 3 }, 'Why'),
    ).toMatchObject({ ok: false, refusal: { id: 'conflict', effect: 'refetch' } });
  });
});
