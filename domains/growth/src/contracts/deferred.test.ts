import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  CONSUMED_EVENT_TYPES,
  GROWTH_CONSUMERS_NOT_BUILT,
  GROWTH_EVENTS,
  GROWTH_EVENTS_NOT_REGISTERED,
  GROWTH_JOBS_NOT_BUILT,
} from './events.js';

/**
 * FIX-GROW-004 Part A (plan sections 2 and 3, D-1, D-15): every event the manifest publishes is
 * either registered or `pending` with its reason; every consumed event is either consumed by a
 * built consumer or named as not built with its reason; every section 16 job is built or named.
 * A later requirement that builds one moves it out of the list, or this fails.
 */
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const manifest = readFileSync(`${root}domains/growth/manifest.yaml`, 'utf8');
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
  readonly events: readonly { constant: string; owner: string; status: string }[];
};

describe('FIX-GROW-004 Part A: what is built and what is deferred, each with why', () => {
  test('published: the six registered events and the four pending ones, as the registry holds them', () => {
    const published = listOf('publishes');
    const registered = GROWTH_EVENTS.map((e) => e.constant);
    const pending = Object.keys(GROWTH_EVENTS_NOT_REGISTERED);
    expect([...registered, ...pending].sort()).toEqual([...published].sort());
    const growth = registry.events.filter((e) => e.owner === 'growth');
    expect(
      growth
        .filter((e) => e.status === 'registered')
        .map((e) => e.constant)
        .sort(),
    ).toEqual([...registered].sort());
    expect(
      growth
        .filter((e) => e.status === 'pending')
        .map((e) => e.constant)
        .sort(),
    ).toEqual([...pending].sort());
  });

  test('consumed: the eight built consumers and the six not built, together the manifest', () => {
    const consumed = listOf('consumes');
    const built = Object.keys(CONSUMED_EVENT_TYPES);
    const notBuilt = Object.keys(GROWTH_CONSUMERS_NOT_BUILT);
    expect(built.filter((c) => notBuilt.includes(c))).toEqual([]);
    expect([...built, ...notBuilt].sort()).toEqual([...consumed].sort());
  });

  test('jobs: the two built jobs and the three not built, together section 16', () => {
    const jobs = listOf('jobs', '  ');
    const notBuilt = Object.keys(GROWTH_JOBS_NOT_BUILT);
    expect(['EvaluateCampaignAudience', 'ProcessCampaignRecipients', ...notBuilt].sort()).toEqual(
      [...jobs].sort(),
    );
  });

  test('every deferral names its reason', () => {
    for (const reason of [
      ...Object.values(GROWTH_EVENTS_NOT_REGISTERED),
      ...Object.values(GROWTH_CONSUMERS_NOT_BUILT),
      ...Object.values(GROWTH_JOBS_NOT_BUILT),
    ]) {
      expect(reason.trim().length).toBeGreaterThan(20);
    }
  });
});
