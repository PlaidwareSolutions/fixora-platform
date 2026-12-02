import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { isCode } from './checks.js';
import { METRIC_CATALOG, catalogEntry, isCatalogMetric } from './metric-catalog.js';

/**
 * FIX-INT-002 plan D-3 (OD-W9-13 A): the initial metric list, values only, each input a registered
 * canonical event, each definition version numbered from 1 with no gap, and nothing that could hold
 * a target, band, colour or threshold.
 */
const registryPath = fileURLToPath(
  new URL('../../../../../contracts/events/registry.json', import.meta.url),
);
const registry = JSON.parse(readFileSync(registryPath, 'utf8')) as {
  readonly events: readonly { readonly event_type: string; readonly status: string }[];
};
const registered = new Set(
  registry.events.filter((e) => e.status === 'registered').map((e) => e.event_type),
);

describe('FIX-INT-002 D-3: the initial metric list (OD-W9-13 A)', () => {
  test('the list is the plan table: five metrics, version 1 each, with their kinds and events', () => {
    expect(
      METRIC_CATALOG.map((e) => [
        e.metricKey,
        e.definitionVersion,
        e.valueKind,
        e.numeratorEvents,
        e.denominatorEvents,
      ]),
    ).toEqual([
      ['SAFETY_ESCALATIONS', 1, 'COUNT', ['fixora.diagnosis_ai.safety_escalated'], null],
      [
        'HUMAN_REVIEW_RATE',
        1,
        'RATIO',
        ['fixora.diagnosis_ai.human_review_requested'],
        ['fixora.diagnosis_ai.ai_analysis_completed'],
      ],
      [
        'MANUAL_DISPATCHES',
        1,
        'COUNT',
        ['fixora.marketplace_fulfillment.manual_dispatch_required'],
        null,
      ],
      [
        'JOB_OFFER_ACCEPTANCE_RATE',
        1,
        'RATIO',
        ['fixora.marketplace_fulfillment.job_accepted'],
        ['fixora.marketplace_fulfillment.job_offered'],
      ],
      [
        'BOOKING_CONVERSION_RATE',
        1,
        'RATIO',
        ['fixora.marketplace_fulfillment.service_requested'],
        ['fixora.diagnosis_ai.diagnostic_result_ready'],
      ],
    ]);
  });

  test('every event counted is a registered canonical event (invariant 2: the change feed)', () => {
    expect(registered.size).toBeGreaterThan(50);
    for (const e of METRIC_CATALOG) {
      for (const type of [...e.numeratorEvents, ...(e.denominatorEvents ?? [])]) {
        expect(registered.has(type), `${e.metricKey} ${type}`).toBe(true);
      }
    }
  });

  test('a COUNT has no denominator and a RATIO has one; every term names at least one event', () => {
    for (const e of METRIC_CATALOG) {
      expect(e.numeratorEvents.length, e.metricKey).toBeGreaterThan(0);
      if (e.valueKind === 'COUNT') expect(e.denominatorEvents, e.metricKey).toBeNull();
      else expect(e.denominatorEvents?.length ?? 0, e.metricKey).toBeGreaterThan(0);
    }
  });

  test('keys are codes; versions run 1, 2, ... per key with no gap and no duplicate (invariant 3)', () => {
    const byKey = new Map<string, number[]>();
    for (const e of METRIC_CATALOG) {
      expect(isCode(e.metricKey), e.metricKey).toBe(true);
      byKey.set(e.metricKey, [...(byKey.get(e.metricKey) ?? []), e.definitionVersion]);
    }
    for (const [key, versions] of byKey) {
      expect(versions, key).toEqual(versions.map((_, i) => i + 1));
    }
    expect(catalogEntry('SAFETY_ESCALATIONS', 1)?.valueKind).toBe('COUNT');
    expect(catalogEntry('SAFETY_ESCALATIONS', 2)).toBeUndefined();
    expect(isCatalogMetric('HUMAN_REVIEW_RATE')).toBe(true);
    expect(isCatalogMetric('REPEAT_RATE')).toBe(false);
  });

  test('values only: no entry has a target, band, colour, threshold or household field, and the list is frozen', () => {
    for (const e of METRIC_CATALOG) {
      expect(Object.keys(e).sort(), e.metricKey).toEqual([
        'definitionVersion',
        'denominatorEvents',
        'metricKey',
        'numeratorEvents',
        'source',
        'valueKind',
      ]);
      expect(e.metricKey).not.toMatch(/TARGET|BAND|COLOU?R|THRESHOLD|HOUSEHOLD|REPEAT|REFERRAL/);
      expect(Object.isFrozen(e)).toBe(true);
      expect(Object.isFrozen(e.numeratorEvents)).toBe(true);
    }
    expect(Object.isFrozen(METRIC_CATALOG)).toBe(true);
  });
});
