import { describe, expect, test } from 'vitest';

import { NEVER_CANCELLED, type ProviderCallContext } from './context.js';
import { PROVIDER_UNAVAILABLE, providerFailure } from './failure.js';
import { createScriptedFake, fail, succeed } from './testing.js';

/** Conspicuous, non-secret sentinels: the fake must never retain or print them. */
const INPUT = { token: 'fixture-input-do-not-retain' };
const CONTEXT: ProviderCallContext = {
  correlationId: 'fixture-correlation-do-not-retain',
  cancellation: NEVER_CANCELLED,
};

describe('createScriptedFake', () => {
  test('delivers scripted outcomes first to last, as resolutions and rejections, and counts calls', async () => {
    const failure = providerFailure(PROVIDER_UNAVAILABLE, { provider: 'p', operation: 'o' });
    const fake = createScriptedFake<typeof INPUT, number>({
      outcomes: [succeed(1), fail(failure), succeed(3)],
    });
    expect(Object.isFrozen(fake)).toBe(true);
    expect(fake.remaining).toBe(3);
    expect(await fake.invoke(INPUT, CONTEXT)).toBe(1);
    await expect(fake.invoke(INPUT, CONTEXT)).rejects.toBe(failure);
    expect(await fake.invoke(INPUT, CONTEXT)).toBe(3);
    expect(fake.callCount).toBe(3);
    expect(fake.remaining).toBe(0);
  });

  test('an exhausted script throws synchronously, counts the call, and names no input', () => {
    const fake = createScriptedFake<typeof INPUT, string>();
    let caught: unknown;
    try {
      void fake.invoke(INPUT, CONTEXT);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(TypeError);
    expect((caught as TypeError).message).toMatch(/no scripted outcome remains for call 1/);
    expect((caught as TypeError).message).not.toContain(INPUT.token);
    expect(fake.callCount).toBe(1);
    expect(() => fake.invoke(INPUT, CONTEXT)).toThrow(/call 2/);
  });

  test('script appends; reset empties the queue and zeroes the count', async () => {
    const fake = createScriptedFake<typeof INPUT, string>({ outcomes: [succeed('a')] });
    fake.script(succeed('b'), fail(new Error('fixture failure')));
    expect(fake.remaining).toBe(3);
    expect(await fake.invoke(INPUT, CONTEXT)).toBe('a');
    expect(await fake.invoke(INPUT, CONTEXT)).toBe('b');
    fake.reset();
    expect(fake.remaining).toBe(0);
    expect(fake.callCount).toBe(0);
    fake.script(succeed('c'));
    expect(await fake.invoke(INPUT, CONTEXT)).toBe('c');
    expect(fake.callCount).toBe(1);
  });

  test('hands values back as given: the test owns its fixtures', async () => {
    const value = { nested: { list: [1, 2] } };
    const fake = createScriptedFake<undefined, typeof value>({ outcomes: [succeed(value)] });
    expect(await fake.invoke(undefined, CONTEXT)).toBe(value);
  });

  test('refuses a malformed fixture with a TypeError before any call', () => {
    const bad: unknown[] = [
      { kind: 'succeed' },
      { kind: 'fail' },
      { kind: 'succeed', value: 1, extra: true },
      { kind: 'fail', error: new Error('x'), value: 1 },
      { kind: 'other', value: 1 },
      'succeed',
      null,
      undefined,
      42,
    ];
    for (const outcome of bad) {
      expect(() => createScriptedFake({ outcomes: [outcome as never] })).toThrow(TypeError);
    }
    expect(() => createScriptedFake({ outcomes: 'nope' as never })).toThrow(TypeError);
    expect(() => createScriptedFake(null as never)).toThrow(TypeError);
    const fake = createScriptedFake<undefined, number>({ outcomes: [succeed(1)] });
    expect(() => {
      fake.script(succeed(2), { kind: 'bogus' } as never);
    }).toThrow(TypeError);
    expect(fake.remaining).toBe(1);
  });

  test('refuses a malformed call context with a TypeError and does not count the call', () => {
    const fake = createScriptedFake<typeof INPUT, number>({ outcomes: [succeed(1)] });
    const contexts: unknown[] = [
      undefined,
      {},
      { correlationId: 7, cancellation: NEVER_CANCELLED },
      { correlationId: 'c', cancellation: {} },
      { correlationId: 'c', cancellation: { aborted: 'no' } },
      { correlationId: 'c' },
    ];
    for (const context of contexts) {
      expect(() => fake.invoke(INPUT, context as ProviderCallContext)).toThrow(TypeError);
    }
    expect(fake.callCount).toBe(0);
    expect(fake.remaining).toBe(1);
  });

  test('accepts any object with an aborted flag as the cancellation, including an AbortSignal-shaped one', async () => {
    const fake = createScriptedFake<typeof INPUT, number>({ outcomes: [succeed(1), succeed(2)] });
    const signalLike = { aborted: true, reason: 'fixture', onabort: null };
    expect(await fake.invoke(INPUT, { correlationId: 'c', cancellation: signalLike })).toBe(1);
    expect(await fake.invoke(INPUT, { correlationId: 'c', cancellation: { aborted: false } })).toBe(
      2,
    );
  });

  test('retains neither the input nor the context', async () => {
    const fake = createScriptedFake<typeof INPUT, number>({ outcomes: [succeed(1)] });
    await fake.invoke(INPUT, CONTEXT);
    const visible = JSON.stringify(fake) + JSON.stringify(Object.values(fake).map(String));
    expect(visible).not.toContain(INPUT.token);
    expect(visible).not.toContain(CONTEXT.correlationId);
    expect(Object.keys(fake).sort()).toEqual([
      'callCount',
      'invoke',
      'remaining',
      'reset',
      'script',
    ]);
  });
});

describe('succeed and fail', () => {
  test('produce frozen outcomes of exactly two keys', () => {
    const ok = succeed('v');
    const ko = fail('e');
    expect(ok).toEqual({ kind: 'succeed', value: 'v' });
    expect(ko).toEqual({ kind: 'fail', error: 'e' });
    expect(Object.isFrozen(ok)).toBe(true);
    expect(Object.isFrozen(ko)).toBe(true);
  });
});
