import { isAppError } from '@fixora/platform-errors';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { unresolved } from '@fixora/platform-policy';
import { describe, expect, test } from 'vitest';

import type { PolicyVersionState } from '../aggregates/policy-version.js';
import { MARKET_ID, REGION_ID } from '../value-objects/fixtures.test-support.js';
import { type GeographyNode, PolicyScope } from '../value-objects/policy-scope.js';
import { assertSubjectPath } from '../value-objects/subject-path.js';
import { AT, day, versionIn } from './lifecycle-fixtures.test-support.js';
import {
  RESOLUTION_FAULT_MESSAGE,
  type ResolutionCandidate,
  resolutionCandidate,
  resolveCandidates,
  resolveEffectiveVersion,
} from './policy-resolution.js';

/*
 * The AC-07 unit table of FIX-RISK-002 (ADR-0010 PE-4 to PE-6 and Verification "Unit,
 * resolution"): winner by geography depth and by trade depth, incomparable and tied ranks failing
 * closed with an error line naming the versions, no applicable version, window edges, versions in
 * other states ignored, values never merged and a moved ancestor. Trade candidates are synthetic:
 * PE-2 refuses every stored trade scope (FIX-RISK-003 hand-off H-7).
 */

const OTHER_MARKET = '9c3d4e5f-6a7b-4c8d-8e9f-0a1b2c3d4e5f';
const US: readonly GeographyNode[] = [{ level: 'country', id: 'US' }];
const TX: readonly GeographyNode[] = [...US, { level: 'state', id: 'US-TX' }];
const MARKET: readonly GeographyNode[] = [...TX, { level: 'market', id: MARKET_ID }];
const REGION: readonly GeographyNode[] = [...MARKET, { level: 'serviceRegion', id: REGION_ID }];
/** The subject's market under another state: a version stored at MARKET then had its state moved. */
const MOVED_MARKET: readonly GeographyNode[] = [
  ...US,
  { level: 'state', id: 'US-OK' },
  { level: 'market', id: MARKET_ID },
];

const SUBJECT = assertSubjectPath({
  geography: { country: 'US', state: 'US-TX', market: MARKET_ID, serviceRegion: REGION_ID },
  trade: 'plumbing',
});

let sequence = 0;

/** Version `v<n>` at `path` and `trade`, in `state`, for days `[from, to)` after AT. */
function c(
  n: number,
  path: readonly GeographyNode[],
  options: {
    readonly trade?: string | null;
    readonly state?: PolicyVersionState;
    readonly from?: number | null;
    readonly to?: number | null;
    readonly values?: Readonly<Record<string, number>>;
  } = {},
): ResolutionCandidate {
  sequence += 1;
  const from = options.from === undefined ? -10 : options.from;
  return {
    versionId: `00000000-0000-4000-9000-${String(n).padStart(6, '0')}${String(sequence).padStart(6, '0')}`,
    label: `v${String(n)}`,
    state: options.state ?? 'ACTIVE',
    path,
    trade: options.trade ?? null,
    effectiveFrom: from === null ? null : day(from),
    effectiveTo: options.to === undefined || options.to === null ? null : day(options.to),
    values: options.values ?? { limit: n },
  };
}

function labelOf(candidates: readonly ResolutionCandidate[], at = AT): string {
  const resolution = resolveCandidates(candidates, SUBJECT, at);
  switch (resolution.kind) {
    case 'found':
      return resolution.candidate.label;
    case 'none':
      return 'none';
    default:
      return `${resolution.kind}:${resolution.labels.join(',')}`;
  }
}

describe('FIX-RISK-002 D8: resolution of the one applicable version (AC-07)', () => {
  const table: readonly (readonly [string, readonly ResolutionCandidate[], string])[] = [
    ['no candidate', [], 'none'],
    ['only the Global version', [c(1, [])], 'v1'],
    ['the deepest geography wins: Global < country', [c(1, []), c(2, US)], 'v2'],
    ['country < state < market < region', [c(4, REGION), c(1, US), c(3, MARKET), c(2, TX)], 'v4'],
    [
      'a deeper version for another market does not apply',
      [c(1, TX), c(2, [...TX, { level: 'market', id: OTHER_MARKET }])],
      'v1',
    ],
    [
      'a version at another state does not apply',
      [c(1, [...US, { level: 'state', id: 'US-CA' }])],
      'none',
    ],
    [
      'the trade dimension: a trade version beats the same geography without',
      [c(1, MARKET), c(2, MARKET, { trade: 'plumbing' })],
      'v2',
    ],
    [
      'a version for another trade does not apply',
      [c(1, TX), c(2, REGION, { trade: 'roofing' })],
      'v1',
    ],
    [
      'dominating in both components wins',
      [c(1, TX, { trade: 'plumbing' }), c(2, MARKET, { trade: 'plumbing' }), c(3, US)],
      'v2',
    ],
    [
      'incomparable: deeper geography against a trade-scoped shallower version',
      [c(1, MARKET), c(2, TX, { trade: 'plumbing' })],
      'ambiguous:v1,v2',
    ],
    [
      'ambiguity names only the undominated versions',
      [c(5, US), c(3, MARKET), c(2, TX, { trade: 'plumbing' })],
      'ambiguous:v2,v3',
    ],
    [
      'two versions at one rank are tied, never first row wins',
      [c(7, MARKET), c(6, MARKET)],
      'ambiguous:v6,v7',
    ],
    [
      'a moved ancestor fails closed, naming the version',
      [c(1, TX), c(2, MOVED_MARKET)],
      'moved-ancestor:v2',
    ],
    [
      'a moved ancestor fails closed even beside a dominating version',
      [c(1, REGION), c(2, MOVED_MARKET)],
      'moved-ancestor:v2',
    ],
    [
      'a moved-ancestor version out of force is ignored',
      [c(1, TX), c(2, MOVED_MARKET, { from: 5 })],
      'v1',
    ],
    [
      'DRAFT, VALIDATED and APPROVED versions are ignored',
      [
        c(1, US),
        c(2, REGION, { state: 'DRAFT', from: null }),
        c(3, REGION, { state: 'VALIDATED', from: null }),
        c(4, REGION, { state: 'APPROVED', from: null }),
      ],
      'v1',
    ],
    [
      'a RETIRED version with an open window is ignored',
      [c(1, US), c(2, REGION, { state: 'RETIRED' })],
      'v1',
    ],
    [
      'an ACTIVE version with no start never applies',
      [c(1, US), c(2, REGION, { from: null })],
      'v1',
    ],
    ['effective_from is inclusive', [c(1, US), c(2, TX, { from: 0 })], 'v2'],
    ['effective_to is exclusive', [c(1, US), c(2, TX, { from: -5, to: 0 })], 'v1'],
    ['a version starting later does not apply yet', [c(1, US), c(2, TX, { from: 1 })], 'v1'],
    ['a version ending later applies', [c(1, US), c(2, TX, { to: 1 })], 'v2'],
  ];

  test.each(table)('%s', (_name, candidates, expected) => {
    expect(labelOf(candidates)).toBe(expected);
  });

  test('the winner is returned whole: its values, never merged with a shallower version (PE-6)', () => {
    const shallow = c(1, US, { values: { limit: 1, cap: 10 } });
    const deep = c(2, TX, { values: { limit: 2 } });
    const resolution = resolveCandidates([shallow, deep], SUBJECT, AT);
    expect(resolution).toEqual({ kind: 'found', candidate: deep });
    if (resolution.kind === 'found') expect(resolution.candidate.values).toEqual({ limit: 2 });
  });

  test('a placeholder version is resolved like any other; evaluation fails it closed (PE-15)', () => {
    const placeholder = { ...c(1, TX), values: { limit: unresolved('FD-09') } };
    expect(resolveCandidates([placeholder], SUBJECT, AT)).toEqual({
      kind: 'found',
      candidate: placeholder,
    });
  });

  test('a subject without a trade: a trade-scoped version does not apply to it', () => {
    const noTrade = assertSubjectPath({ geography: { country: 'US', state: 'US-TX' } });
    expect(
      resolveCandidates([c(1, US), c(2, TX, { trade: 'plumbing' })], noTrade, AT),
    ).toMatchObject({
      kind: 'found',
      candidate: { label: 'v1' },
    });
  });

  test('a shallower subject: a deeper version does not apply', () => {
    const countryOnly = assertSubjectPath({ geography: { country: 'US' } });
    expect(resolveCandidates([c(1, US), c(2, TX)], countryOnly, AT)).toMatchObject({
      kind: 'found',
      candidate: { label: 'v1' },
    });
  });

  test('pure: the same inputs give the same resolution, the inputs are not changed, an invalid at is a TypeError', () => {
    const candidates = Object.freeze([c(1, US), c(2, TX)]);
    expect(resolveCandidates(candidates, SUBJECT, AT)).toEqual(
      resolveCandidates(candidates, SUBJECT, AT),
    );
    expect(() => resolveCandidates(candidates, SUBJECT, new Date(Number.NaN))).toThrow(TypeError);
  });

  test('the candidate of a stored version: its geography path, no trade, its window and values', () => {
    const version = versionIn('ACTIVE', { effectiveFrom: day(-1) });
    expect(resolutionCandidate(version)).toEqual({
      versionId: version.id,
      label: version.label,
      state: 'ACTIVE',
      path: PolicyScope.geographyPath(version.scope),
      trade: null,
      effectiveFrom: version.effectiveFrom,
      effectiveTo: version.effectiveTo,
      values: version.conditions,
    });
  });
});

describe('FIX-RISK-002 D8: resolveEffectiveVersion fails closed with an error line (PE-4, PE-5)', () => {
  function harness() {
    const sink = createMemorySink();
    const logger = createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink,
      level: 'debug',
    });
    return { sink, logger };
  }

  test('a winner is returned, none is undefined, and nothing is logged', () => {
    const { sink, logger } = harness();
    const context = { policyName: 'fixture.limit', logger };
    expect(resolveEffectiveVersion([c(1, US), c(2, TX)], SUBJECT, AT, context)?.label).toBe('v2');
    expect(resolveEffectiveVersion([], SUBJECT, AT, context)).toBeUndefined();
    expect(sink.records).toEqual([]);
  });

  test.each([
    ['incomparable ranks', [c(1, MARKET), c(2, TX, { trade: 'plumbing' })], 'ambiguous', 'v1, v2'],
    ['tied ranks', [c(3, MARKET), c(4, MARKET)], 'ambiguous', 'v3, v4'],
    ['a moved ancestor', [c(5, MOVED_MARKET)], 'moved-ancestor', 'v5'],
  ])(
    '%s: POLICY_UNRESOLVED with a cause naming the versions, and one error line',
    (_name, candidates, fault, versions) => {
      const { sink, logger } = harness();
      let thrown: unknown;
      try {
        resolveEffectiveVersion(candidates, SUBJECT, AT, { policyName: 'fixture.limit', logger });
      } catch (error) {
        thrown = error;
      }
      expect(isAppError(thrown) && thrown.code).toBe('POLICY_UNRESOLVED');
      const cause = (thrown as Error).cause as Error;
      expect(cause.message).toContain('policy "fixture.limit"');
      expect(cause.message).toContain(versions);
      expect(JSON.stringify(thrown)).not.toMatch(/fixture\.limit|v\d/);
      expect(sink.records).toHaveLength(1);
      expect(sink.records[0]).toMatchObject({
        level: 'error',
        message: RESOLUTION_FAULT_MESSAGE,
        policy_name: 'fixture.limit',
        fault,
        versions,
      });
    },
  );

  test('a logger that throws never changes the fail-closed outcome', () => {
    const throwing = {
      ...harness().logger,
      error: () => {
        throw new Error('sink down');
      },
    };
    expect(() =>
      resolveEffectiveVersion([c(1, MARKET), c(2, MARKET)], SUBJECT, AT, {
        policyName: 'fixture.limit',
        logger: throwing,
      }),
    ).toThrow(expect.objectContaining({ code: 'POLICY_UNRESOLVED' }) as Error);
  });
});
