import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { METRIC_CATALOG } from '../domain/value-objects/metric-catalog.js';
import {
  CONSUMED_EVENT_TYPES,
  INTELLIGENCE_CONSUMERS_NOT_BUILT,
  INTELLIGENCE_EVENTS,
  INTELLIGENCE_EVENTS_NOT_REGISTERED,
  INTELLIGENCE_JOBS_NOT_BUILT,
  PROJECTED_EVENT_TYPES,
  factTypeOf,
} from './events.js';

/**
 * FIX-INT-004 (plan sections 2 and 3): every event the manifest publishes is either registered or
 * `pending` with its reason; every consumed event is one a built consumer reads and is registered
 * by its producer; every producer of specification section 10 that is not consumed is named with
 * its reason; every section 16 job is built or named. A later requirement that builds one moves it
 * out of its list, or this fails.
 */
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const manifest = readFileSync(`${root}domains/intelligence/manifest.yaml`, 'utf8');
const listOf = (key: string, indent = ''): string[] => {
  const block =
    new RegExp(`^${indent}${key}:\\n((?:(?:[ \\t]+.*|[ \\t]*#.*|)\\n)*)`, 'm').exec(
      manifest,
    )?.[1] ?? '';
  return [...block.matchAll(/^[ \t]+-[ \t]+([A-Za-z][A-Za-z0-9_]*)[ \t]*$/gm)].map(
    (m) => m[1] ?? '',
  );
};
const registry = JSON.parse(readFileSync(`${root}contracts/events/registry.json`, 'utf8')) as {
  readonly events: readonly {
    constant: string;
    event_type: string;
    owner: string;
    status: string;
  }[];
};
const BUILT_JOBS = [
  'ProjectCanonicalEvents',
  'ComputeMetrics',
  'EvaluateModels',
  'RebuildAnalyticsProjection',
];

describe('FIX-INT-004: what is built and what is deferred, each with why', () => {
  test('published: the two registered events and the five pending ones, as the registry holds them', () => {
    const registered = INTELLIGENCE_EVENTS.map((e) => e.constant);
    const pending = Object.keys(INTELLIGENCE_EVENTS_NOT_REGISTERED);
    expect([...registered, ...pending].sort()).toEqual([...listOf('publishes')].sort());
    const own = registry.events.filter((e) => e.owner === 'intelligence');
    const withStatus = (status: string) =>
      own
        .filter((e) => e.status === status)
        .map((e) => e.constant)
        .sort();
    expect(withStatus('registered')).toEqual([...registered].sort());
    expect(withStatus('pending')).toEqual([...pending].sort());
    for (const event of INTELLIGENCE_EVENTS) {
      expect(own.find((e) => e.constant === event.constant)?.event_type).toBe(event.eventType);
    }
  });

  test('consumed: the manifest lists exactly the events a built consumer reads, each registered by its producer', () => {
    const built = { ...PROJECTED_EVENT_TYPES, ...CONSUMED_EVENT_TYPES };
    expect(Object.keys(built).sort()).toEqual([...listOf('consumes')].sort());
    expect(Object.keys(built)).toHaveLength(18);
    for (const [constant, eventType] of Object.entries(built)) {
      const entry = registry.events.find((e) => e.event_type === eventType);
      expect(entry, constant).toMatchObject({ constant, status: 'registered' });
      expect(entry?.owner, constant).not.toBe('intelligence');
    }
    // the two lists agree where they overlap
    for (const [constant, eventType] of Object.entries(CONSUMED_EVENT_TYPES)) {
      expect(PROJECTED_EVENT_TYPES[constant] ?? eventType).toBe(eventType);
    }
  });

  test('the projected event types are exactly the events the metric list counts', () => {
    const counted = METRIC_CATALOG.flatMap((e) => [
      ...e.numeratorEvents,
      ...(e.denominatorEvents ?? []),
    ]);
    expect([...new Set(counted)].sort()).toEqual(Object.values(PROJECTED_EVENT_TYPES).sort());
    for (const [constant, eventType] of Object.entries(PROJECTED_EVENT_TYPES)) {
      expect(factTypeOf(eventType)).toBe(constant);
    }
    expect(factTypeOf('fixora.growth.campaign_started')).toBeUndefined();
  });

  test('producers not consumed: each is a domain, none owns a consumed event, and with the consumed owners they are every other domain', () => {
    const notBuilt = Object.keys(INTELLIGENCE_CONSUMERS_NOT_BUILT);
    for (const domain of notBuilt) {
      expect(existsSync(`${root}domains/${domain}/manifest.yaml`), domain).toBe(true);
    }
    const consumedTypes = new Set([
      ...Object.values(PROJECTED_EVENT_TYPES),
      ...Object.values(CONSUMED_EVENT_TYPES),
    ]);
    const consumedOwners = [
      ...new Set(
        registry.events.filter((e) => consumedTypes.has(e.event_type)).map((e) => e.owner),
      ),
    ];
    expect(consumedOwners.filter((owner) => notBuilt.includes(owner))).toEqual([]);
    const every = [...new Set(registry.events.map((e) => e.owner))].filter(
      (owner) => owner !== 'intelligence',
    );
    expect([...consumedOwners, ...notBuilt].sort()).toEqual(every.sort());
  });

  test('jobs: the four built jobs and the two not built, together section 16', () => {
    const notBuilt = Object.keys(INTELLIGENCE_JOBS_NOT_BUILT);
    expect([...BUILT_JOBS, ...notBuilt].sort()).toEqual([...listOf('jobs', '  ')].sort());
  });

  test('every deferral names its reason', () => {
    for (const reason of [
      ...Object.values(INTELLIGENCE_EVENTS_NOT_REGISTERED),
      ...Object.values(INTELLIGENCE_CONSUMERS_NOT_BUILT),
      ...Object.values(INTELLIGENCE_JOBS_NOT_BUILT),
    ]) {
      expect(reason.trim().length).toBeGreaterThan(20);
    }
  });
});
