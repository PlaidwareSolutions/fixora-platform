import { describe, expect, test } from 'vitest';

import { defineFlag } from './definition.js';
import { RESOLUTION_REASONS, resolveFlag, rolloutBucket } from './resolve.js';
import type { FlagSource } from './source.js';
import type { FlagState } from './state.js';
import { createInMemoryFlagSource } from './testing.js';

/** A test-only flag; no real flag is declared anywhere. */
const NEW_FLOW = defineFlag({
  key: 'FIXTURE_NEW_FLOW',
  owner: 'FIX-PLAT-007',
  description: 'Test-only: gates a fixture workflow.',
});

const AT = new Date('2026-10-08T12:00:00.000Z');
const clock = () => AT;
const sourceOf = (...states: FlagState[]) => createInMemoryFlagSource({ states });
const state = (rules: FlagState['rules'], version = 'r1'): FlagState => ({
  flag: NEW_FLOW.key,
  version,
  rules,
});
const answering = (value: unknown): FlagSource => ({
  name: 'odd',
  flagState: () => Promise.resolve(value as FlagState),
});

/**
 * A local stand-in for a server-side authorisation decision. It deliberately takes no flag input:
 * authority is decided elsewhere, and nothing a flag resolves can reach it (FIX-PLAT-007 AM-4).
 */
function authorizeFixture(actor: { readonly role: string }): 'allow' | 'deny' {
  return actor.role === 'fixture-operator' ? 'allow' : 'deny';
}

/** A handler that branches on the rollout after authorisation decided, independently. */
async function handle(
  market: string,
  actor: { readonly role: string },
  source: FlagSource,
): Promise<{ readonly authority: 'allow' | 'deny'; readonly path: 'new' | 'existing' }> {
  const authority = authorizeFixture(actor);
  const rollout = await resolveFlag(
    { flag: NEW_FLOW, context: { environment: 'staging', market } },
    { source, clock },
  );
  return { authority, path: rollout.enabled ? 'new' : 'existing' };
}

describe('resolveFlag: AC-01, rollout varies without changing authority', () => {
  test('the flag changes the code path by market while authority is the same in both markets', async () => {
    const source = sourceOf(
      state([
        { target: { market: 'market-a' }, enabled: true },
        { target: {}, enabled: false },
      ]),
    );
    const denied = { role: 'fixture-viewer' };
    const allowed = { role: 'fixture-operator' };
    expect(await handle('market-a', denied, source)).toEqual({ authority: 'deny', path: 'new' });
    expect(await handle('market-b', denied, source)).toEqual({
      authority: 'deny',
      path: 'existing',
    });
    expect(await handle('market-a', allowed, source)).toEqual({ authority: 'allow', path: 'new' });
    expect(await handle('market-b', allowed, source)).toEqual({
      authority: 'allow',
      path: 'existing',
    });
  });

  test('the resolution is a frozen release-control answer with its version, reason and time', async () => {
    const resolution = await resolveFlag(
      { flag: NEW_FLOW, context: { environment: 'staging', market: 'market-a' } },
      { source: sourceOf(state([{ target: { market: 'market-a' }, enabled: true }], 'r7')), clock },
    );
    expect(resolution).toEqual({
      flag: 'FIXTURE_NEW_FLOW',
      version: 'r7',
      enabled: true,
      reason: 'rule-on',
      evaluatedAt: AT,
    });
    expect(Object.isFrozen(resolution)).toBe(true);
    expect(Object.keys(resolution)).not.toContain('subject');
  });
});

describe('resolveFlag: targeting and rule order', () => {
  test('a rule matches only when every attribute it names equals the context', async () => {
    const source = sourceOf(
      state([
        { target: { environment: 'staging', market: 'm', trade: 't', cohort: 'c' }, enabled: true },
      ]),
    );
    const on = { environment: 'staging', market: 'm', trade: 't', cohort: 'c' };
    expect((await resolveFlag({ flag: NEW_FLOW, context: on }, { source, clock })).enabled).toBe(
      true,
    );
    for (const context of [
      { ...on, environment: 'production' },
      { ...on, market: 'other' },
      { ...on, trade: 'other' },
      { environment: 'staging', market: 'm', trade: 't' },
    ]) {
      const resolution = await resolveFlag({ flag: NEW_FLOW, context }, { source, clock });
      expect([resolution.enabled, resolution.reason]).toEqual([false, 'no-match']);
    }
  });

  test('the first matching rule wins in the order the source supplies; no specificity is applied', async () => {
    const context = { environment: 'staging', market: 'market-a' };
    const offFirst = sourceOf(
      state([
        { target: {}, enabled: false },
        { target: { market: 'market-a' }, enabled: true },
      ]),
    );
    const onFirst = sourceOf(
      state([
        { target: { market: 'market-a' }, enabled: true },
        { target: {}, enabled: false },
      ]),
    );
    expect(
      await resolveFlag({ flag: NEW_FLOW, context }, { source: offFirst, clock }),
    ).toMatchObject({
      enabled: false,
      reason: 'rule-off',
    });
    expect(
      await resolveFlag({ flag: NEW_FLOW, context }, { source: onFirst, clock }),
    ).toMatchObject({
      enabled: true,
      reason: 'rule-on',
    });
  });
});

describe('resolveFlag: percentage rollout', () => {
  test('the bucket is stable for a flag and subject, independent across flags, and in 0..99', () => {
    expect(rolloutBucket('FIXTURE_NEW_FLOW', 'subject-1')).toBe(
      rolloutBucket('FIXTURE_NEW_FLOW', 'subject-1'),
    );
    const buckets = new Set<number>();
    for (let i = 0; i < 500; i += 1) {
      const bucket = rolloutBucket('FIXTURE_NEW_FLOW', `subject-${String(i)}`);
      expect(bucket).toBeGreaterThanOrEqual(0);
      expect(bucket).toBeLessThan(100);
      buckets.add(bucket);
    }
    expect(buckets.size).toBeGreaterThan(80);
    const differs = Array.from({ length: 50 }, (_, i) => `subject-${String(i)}`).some(
      (subject) =>
        rolloutBucket('FIXTURE_NEW_FLOW', subject) !== rolloutBucket('FIXTURE_OTHER', subject),
    );
    expect(differs).toBe(true);
  });

  test('a subject is on exactly when its bucket is below the percentage, the same answer every time', async () => {
    const source = sourceOf(state([{ target: {}, enabled: true, percentage: 30 }]));
    let on = 0;
    for (let i = 0; i < 1000; i += 1) {
      const subject = `subject-${String(i)}`;
      const context = { environment: 'staging', subject };
      const first = await resolveFlag({ flag: NEW_FLOW, context }, { source, clock });
      const again = await resolveFlag({ flag: NEW_FLOW, context }, { source, clock });
      expect(first.enabled).toBe(rolloutBucket(NEW_FLOW.key, subject) < 30);
      expect(again.enabled).toBe(first.enabled);
      expect(first.reason).toBe('percentage');
      if (first.enabled) on += 1;
    }
    expect(on).toBeGreaterThan(220);
    expect(on).toBeLessThan(380);
  });

  test('0 percent is always off and 100 percent always on for any subject', async () => {
    for (const [percentage, expected] of [
      [0, false],
      [100, true],
    ] as const) {
      const source = sourceOf(state([{ target: {}, enabled: true, percentage }]));
      for (let i = 0; i < 50; i += 1) {
        const context = { environment: 'staging', subject: `s-${String(i)}` };
        expect((await resolveFlag({ flag: NEW_FLOW, context }, { source, clock })).enabled).toBe(
          expected,
        );
      }
    }
  });

  test('a percentage rule without a subject is off, never a global rollout identity', async () => {
    const source = sourceOf(state([{ target: {}, enabled: true, percentage: 100 }]));
    expect(
      await resolveFlag({ flag: NEW_FLOW, context: { environment: 'staging' } }, { source, clock }),
    ).toMatchObject({ enabled: false, reason: 'no-subject' });
  });
});

describe('resolveFlag: AC-03, off by default with an explicit reason', () => {
  const context = { environment: 'staging', market: 'market-a', subject: 's-1' };

  test('no state is off (no-state)', async () => {
    expect(await resolveFlag({ flag: NEW_FLOW, context }, { source: sourceOf(), clock })).toEqual({
      flag: NEW_FLOW.key,
      enabled: false,
      reason: 'no-state',
      evaluatedAt: AT,
    });
  });

  test('a source failure of any kind is off (source-unavailable), never a throw', async () => {
    const failing = sourceOf(state([{ target: {}, enabled: true }]));
    failing.setUnavailable(new Error('fixture outage'));
    const throwingSync: FlagSource = {
      name: 'sync',
      flagState: () => {
        throw new Error('fixture');
      },
    };
    for (const source of [failing, throwingSync]) {
      expect(await resolveFlag({ flag: NEW_FLOW, context }, { source, clock })).toMatchObject({
        enabled: false,
        reason: 'source-unavailable',
      });
    }
  });

  test('a malformed state is off (invalid-state), even if it would say enabled', async () => {
    // `then` is left alone so the value reaches the state reader rather than failing the promise.
    const hostile = new Proxy(
      {},
      {
        get(_target, property) {
          if (property === 'then') return undefined;
          throw new Error('fixture trap');
        },
        ownKeys() {
          throw new Error('fixture trap');
        },
      },
    );
    for (const value of [
      null,
      'on',
      true,
      { flag: 'FIXTURE_OTHER', version: 'r1', rules: [{ target: {}, enabled: true }] },
      { flag: NEW_FLOW.key, version: '', rules: [{ target: {}, enabled: true }] },
      { flag: NEW_FLOW.key, version: 'r1' },
      { flag: NEW_FLOW.key, version: 'r1', rules: [{ enabled: true }] },
      { flag: NEW_FLOW.key, version: 'r1', rules: [{ target: { region: 'x' }, enabled: true }] },
      { flag: NEW_FLOW.key, version: 'r1', rules: [{ target: { market: '' }, enabled: true }] },
      { flag: NEW_FLOW.key, version: 'r1', rules: [{ target: {}, enabled: 'yes' }] },
      {
        flag: NEW_FLOW.key,
        version: 'r1',
        rules: [{ target: {}, enabled: true, percentage: 101 }],
      },
      {
        flag: NEW_FLOW.key,
        version: 'r1',
        rules: [{ target: {}, enabled: true, percentage: 12.5 }],
      },
      {
        flag: NEW_FLOW.key,
        version: 'r1',
        rules: [{ target: {}, enabled: false, percentage: 50 }],
      },
      { flag: NEW_FLOW.key, version: 'r1', rules: [{ target: {}, enabled: true, extra: 1 }] },
      hostile,
    ]) {
      expect(
        await resolveFlag({ flag: NEW_FLOW, context }, { source: answering(value), clock }),
      ).toMatchObject({
        enabled: false,
        reason: 'invalid-state',
      });
    }
  });

  test('no matching rule, and no rules at all, are off (no-match) with the version', async () => {
    for (const rules of [
      [],
      [{ target: { market: 'elsewhere' }, enabled: true }],
    ] as FlagState['rules'][]) {
      expect(
        await resolveFlag(
          { flag: NEW_FLOW, context },
          { source: sourceOf(state(rules, 'r3')), clock },
        ),
      ).toMatchObject({ version: 'r3', enabled: false, reason: 'no-match' });
    }
  });

  test('every resolution reason other than a matching on-rule or a bucket hit is off', () => {
    expect(RESOLUTION_REASONS).toEqual([
      'rule-on',
      'rule-off',
      'percentage',
      'no-subject',
      'no-match',
      'no-state',
      'invalid-state',
      'source-unavailable',
    ]);
  });
});

describe('resolveFlag: programming errors and purity', () => {
  test('an undeclared flag, an invalid context or invalid dependencies are a TypeError before the source is asked', async () => {
    const source = sourceOf(state([{ target: {}, enabled: true }]));
    const cases: [unknown, unknown, string][] = [
      [undefined, { source }, 'input must be an object'],
      [
        { flag: NEW_FLOW, context: { environment: 'staging' } },
        undefined,
        'deps must be an object',
      ],
      [
        { flag: { ...NEW_FLOW }, context: { environment: 'staging' } },
        { source },
        'declared with defineFlag',
      ],
      [
        { flag: 'FIXTURE_NEW_FLOW', context: { environment: 'staging' } },
        { source },
        'declared with defineFlag',
      ],
      [{ flag: NEW_FLOW, context: {} }, { source }, 'input.context'],
      [{ flag: NEW_FLOW, context: { environment: '' } }, { source }, 'input.context'],
      [
        { flag: NEW_FLOW, context: { environment: 'staging', region: 'x' } },
        { source },
        'input.context',
      ],
      [
        { flag: NEW_FLOW, context: { environment: 'staging', subject: '' } },
        { source },
        'input.context',
      ],
      [
        { flag: NEW_FLOW, context: { environment: 'staging' } },
        { source: { name: 'x' } },
        'deps.source',
      ],
      [
        { flag: NEW_FLOW, context: { environment: 'staging' } },
        { source, clock: () => 'now' },
        'deps.clock',
      ],
    ];
    for (const [input, deps, message] of cases) {
      await expect(resolveFlag(input as never, deps as never)).rejects.toThrow(message);
      await expect(resolveFlag(input as never, deps as never)).rejects.toBeInstanceOf(TypeError);
    }
    expect(source.lookupCount).toBe(0);
  });

  test('nothing is cached: every resolution asks the source, so a rollback applies at once', async () => {
    let current = state([{ target: {}, enabled: true }], 'r1');
    let calls = 0;
    const source: FlagSource = {
      name: 'changing',
      flagState: () => {
        calls += 1;
        return Promise.resolve(current);
      },
    };
    const context = { environment: 'staging' };
    expect((await resolveFlag({ flag: NEW_FLOW, context }, { source, clock })).enabled).toBe(true);
    current = state([{ target: {}, enabled: false }], 'r2');
    expect(await resolveFlag({ flag: NEW_FLOW, context }, { source, clock })).toMatchObject({
      version: 'r2',
      enabled: false,
    });
    expect(calls).toBe(2);
  });
});
