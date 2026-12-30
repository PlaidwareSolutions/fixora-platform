import type { AnalyticsCatalogMetric } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  WITHHELD_STANDING_TEXT,
  at,
  isShown,
  kindWords,
  mayRebuild,
  metricKeyOf,
  metricWords,
  ownMetricWords,
  minimumText,
  nextVersion,
  periodText,
  placeText,
  projectionStateWords,
  reasonProblem,
  recordedVersion,
  valueText,
} from './rules';

const version = (n: number, definedAt: string | null) => ({
  definition_version: n,
  value_kind: 'COUNT' as const,
  numerator_events: ['fixora.a.b'],
  denominator_events: null,
  defined_at: definedAt,
});
const metric = (...versions: ReturnType<typeof version>[]): AnalyticsCatalogMetric => ({
  metric_key: 'SAFETY_ESCALATIONS',
  source: 'INITIAL_DEPLOYMENT_SPECIFICATION_48',
  versions,
});

describe('the analytics words and rules (FIX-MGMT-011 D-4 to D-8)', () => {
  it('a withheld value never prints a number, whatever else the answer carries (B1)', () => {
    for (const reason of [
      'MINIMUM_GROUP_SIZE_UNDECIDED',
      'BELOW_MINIMUM_GROUP_SIZE',
      'PROJECTION_NOT_CURRENT',
    ] as const) {
      // a server that wrongly sent the counts with a withheld status: they are still not printed
      const text = valueText({ status: 'WITHHELD', reason, numerator: 7, denominator: 9 }, 'RATIO');
      expect(text, reason).toMatch(/^Withheld: /);
      expect(text, reason).not.toMatch(/\d/);
    }
    expect(valueText({ status: 'WITHHELD' }, 'COUNT')).toBe('Withheld');
    expect(
      valueText(
        { status: 'WITHHELD', reason: 'SOMETHING_NEW' as 'PROJECTION_NOT_CURRENT' },
        'COUNT',
      ),
    ).toBe('Withheld');
    expect(isShown({ status: 'WITHHELD', numerator: 7 }, 'COUNT')).toBe(false);
  });

  it('a shown value is the counts as sent: a count, or "n of d"; never a percentage', () => {
    expect(valueText({ status: 'SHOWN', numerator: 12, denominator: null }, 'COUNT')).toBe('12');
    expect(valueText({ status: 'SHOWN', numerator: 12, denominator: 40 }, 'RATIO')).toBe(
      '12 of 40',
    );
    expect(valueText({ status: 'SHOWN', numerator: 0, denominator: 0 }, 'RATIO')).toBe('0 of 0');
    expect(isShown({ status: 'SHOWN', numerator: 12, denominator: 40 }, 'RATIO')).toBe(true);
  });

  it('a malformed shown value reads as withheld (fail closed)', () => {
    expect(valueText({ status: 'SHOWN' }, 'COUNT')).toBe('Withheld');
    expect(valueText({ status: 'SHOWN', numerator: -1 }, 'COUNT')).toBe('Withheld');
    expect(valueText({ status: 'SHOWN', numerator: 1.5 }, 'COUNT')).toBe('Withheld');
    expect(valueText({ status: 'SHOWN', numerator: 3, denominator: null }, 'RATIO')).toBe(
      'Withheld',
    );
    expect(valueText({ status: 'SHOWN', numerator: 3 }, 'SOMETHING_NEW')).toBe('Withheld');
    expect(valueText({ status: 'OTHER' as 'SHOWN', numerator: 3 }, 'COUNT')).toBe('Withheld');
  });

  it('the standing notice says nothing is shown while no minimum is given (OD-W9-15)', () => {
    expect(minimumText(null)).toBe(WITHHELD_STANDING_TEXT);
    expect(minimumText(null)).toContain('withheld while the server gives no smallest group');
    expect(minimumText(10)).toContain(
      'at least 10, and it is shown rounded down to a multiple of 10',
    );
    // the minimum alone is not a guarantee (OD-INT-002-02 is open): the words promise none
    expect(minimumText(10)).not.toMatch(/cannot|never|guarantee/);
  });

  it('the period of a figure is its day as the server counts it, in every zone', () => {
    // the suite runs west of UTC, where the first moment of the day is still the evening before
    expect(periodText('2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z')).toBe(
      'Dec 1, 2026 (UTC day)',
    );
    expect(periodText('2026-12-01T06:00:00.000Z', '2026-12-02T06:00:00.000Z')).toBe(
      'Dec 1, 2026, 12:00 AM CST to Dec 2, 2026, 12:00 AM CST',
    );
  });

  it('a place is a service region, a market or all markets, and never finer', () => {
    const region = 'aaaaaaaa-0000-4000-8000-000000000001';
    const market = 'bbbbbbbb-0000-4000-8000-000000000001';
    expect(placeText({ market_id: market, service_region_id: region })).toBe(
      'Service region aaaaaaaa',
    );
    expect(placeText({ market_id: market, service_region_id: null })).toBe('Market bbbbbbbb');
    expect(placeText({ market_id: null, service_region_id: null })).toBe('All markets');
  });

  it('a rebuild is offered only from up to date or out of date counts', () => {
    expect(
      ([null, 'PENDING', 'CURRENT', 'STALE', 'REBUILDING'] as const).filter(mayRebuild),
    ).toEqual(['CURRENT', 'STALE']);
    const words = ([null, 'PENDING', 'CURRENT', 'STALE', 'REBUILDING'] as const).map(
      projectionStateWords,
    );
    expect(new Set(words).size).toBe(5);
  });

  it('the next version is the one after the newest recorded, only when the list holds it', () => {
    const none = metric(version(1, null));
    expect(recordedVersion(none)).toBeUndefined();
    expect(nextVersion(none)?.definition_version).toBe(1);
    const done = metric(version(1, '2026-12-01T00:00:00.000Z'));
    expect(recordedVersion(done)?.definition_version).toBe(1);
    expect(nextVersion(done)).toBeUndefined();
    const newer = metric(
      version(1, '2026-12-01T00:00:00.000Z'),
      version(2, null),
      version(3, null),
    );
    expect(recordedVersion(newer)?.definition_version).toBe(1);
    expect(nextVersion(newer)?.definition_version).toBe(2);
  });

  it('words exist for the listed metrics, and a code this build does not know still reads', () => {
    expect(metricWords('HUMAN_REVIEW_RATE')).toBe('Human review rate');
    expect(metricWords('SOME_NEW_METRIC')).toBe('Some new metric');
    expect(metricWords('constructor')).toBe('Constructor');
    // before the read answers, a key of the address is named only in words of this app's own
    expect(ownMetricWords('HUMAN_REVIEW_RATE')).toBe('Human review rate');
    expect(ownMetricWords('SOME_NEW_METRIC')).toBeUndefined();
    expect(ownMetricWords('constructor')).toBeUndefined();
    expect(kindWords('COUNT')).not.toBe(kindWords('RATIO'));
    expect(at('2026-12-02T07:15:00.000Z')).toBe('Dec 2, 2026, 1:15 AM CST');
    expect(at(null)).toBe('not yet');
  });

  it('a path is a metric key or nothing', () => {
    expect(metricKeyOf('SAFETY_ESCALATIONS')).toBe('SAFETY_ESCALATIONS');
    for (const bad of ['safety', '..%2Fcatalog', 'A/B', '%E0%A4%A', '', 'A'.repeat(65)]) {
      expect(metricKeyOf(bad), bad).toBeUndefined();
    }
  });

  it('a reason is one non-blank line of at most 1000 characters', () => {
    expect(reasonProblem('Quarterly review')).toBeUndefined();
    expect(reasonProblem('   ')).toBeDefined();
    expect(reasonProblem('a'.repeat(1001))).toBeDefined();
    expect(reasonProblem('two\nlines')).toBeDefined();
  });
});
