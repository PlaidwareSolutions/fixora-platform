/* Deliberately exercise non-Error throws/rejections and inert callbacks at an untrusted boundary. */
/* eslint-disable @typescript-eslint/only-throw-error, @typescript-eslint/prefer-promise-reject-errors, @typescript-eslint/no-empty-function */
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';

import { invokeProvider, ProviderFailure } from './index.js';
import type { ProviderCall, ProviderFailureState } from './index.js';

function setup(effect: 'read' | 'mutation' = 'read'): {
  call: ProviderCall;
  warn: ReturnType<typeof vi.fn>;
  error: ReturnType<typeof vi.fn>;
} {
  const warn = vi.fn();
  const error = vi.fn();
  return {
    call: {
      provider: 'example',
      operation: 'quote.create',
      effect,
      timeoutMs: 100,
      log: {
        level: 'debug',
        isEnabled: () => true,
        child() {
          return this;
        },
        debug: vi.fn(),
        info: vi.fn(),
        warn,
        error,
      },
    },
    warn,
    error,
  };
}
afterEach(() => {
  vi.useRealTimers();
});

describe('provider invocation', () => {
  test('a missing or invalid Logger level fails before invoking', async () => {
    const { call } = setup();
    const fn = vi.fn(() => Promise.resolve(1));
    await expect(
      invokeProvider(
        { ...call, log: { ...call.log, level: 'invalid' } } as unknown as ProviderCall,
        fn,
      ),
    ).rejects.toBeInstanceOf(TypeError);
    expect(fn).not.toHaveBeenCalled();
  });
  test('a revoked proxy thrown by a provider remains an ordinary sanitized failure', async () => {
    const proxy = Proxy.revocable({}, {});
    proxy.revoke();
    await expect(
      invokeProvider(setup().call, () => Promise.reject(proxy.proxy)),
    ).rejects.toMatchObject({ kind: 'faulty', causeCategory: 'thrown-non-error' });
  });
  test('settlement wins before cooperative abort rejection, with one logging attempt', async () => {
    vi.useFakeTimers();
    const { call, warn, error } = setup('mutation');
    const classify = vi.fn();
    const caught = invokeProvider(
      { ...call, classify },
      (signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener(
            'abort',
            () => {
              reject(new Error('private abort reaction'));
            },
            { once: true },
          );
        }),
    ).catch((value: unknown) => value);
    await vi.advanceTimersByTimeAsync(100);
    expect(await caught).toMatchObject({ kind: 'outcome-unknown', causeCategory: 'timeout' });
    expect(classify).not.toHaveBeenCalled();
    expect(warn.mock.calls.length + error.mock.calls.length).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  test('provider success at the deadline and later abort cannot settle twice', async () => {
    vi.useFakeTimers();
    const { call, warn, error } = setup();
    const caller = new AbortController();
    const caught = invokeProvider(
      { ...call, signal: caller.signal },
      () =>
        new Promise((resolve) => {
          setTimeout(() => {
            resolve('late');
          }, 100);
        }),
    ).catch((value: unknown) => value);
    await vi.advanceTimersByTimeAsync(100);
    caller.abort();
    expect(await caught).toMatchObject({ causeCategory: 'timeout' });
    expect(warn.mock.calls.length + error.mock.calls.length).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  test('success is unchanged and silent; no outstanding timer/listener', async () => {
    vi.useFakeTimers();
    const { call, warn, error } = setup();
    const caller = new AbortController();
    const remove = vi.spyOn(caller.signal, 'removeEventListener');
    const result = { untouched: true };
    await expect(
      invokeProvider({ ...call, signal: caller.signal }, () => Promise.resolve(result)),
    ).resolves.toBe(result);
    caller.abort();
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  test.each([0, -1, 0.5, NaN, Infinity, 2_147_483_648, Number.MAX_SAFE_INTEGER])(
    'rejects invalid timeout %s before invocation or logging',
    async (timeoutMs) => {
      const { call, warn, error } = setup();
      const fn = vi.fn(() => Promise.resolve(1));
      await expect(invokeProvider({ ...call, timeoutMs }, fn)).rejects.toBeInstanceOf(TypeError);
      expect(fn).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    },
  );
  test.each([1, 2_147_483_647])(
    'accepts representable timeout %s without a policy ceiling',
    async (timeoutMs) => {
      await expect(
        invokeProvider({ ...setup().call, timeoutMs }, () => Promise.resolve(1)),
      ).resolves.toBe(1);
    },
  );
  test.each([
    { log: undefined },
    { effect: 'write' },
    { provider: 'bad label' },
    { timeoutMs: undefined },
    { classify: true },
    { signal: {} },
  ])('rejects malformed call %o', async (patch) => {
    const fn = vi.fn(() => Promise.resolve(1));
    await expect(
      invokeProvider({ ...setup().call, ...patch } as ProviderCall, fn),
    ).rejects.toBeInstanceOf(TypeError);
    expect(fn).not.toHaveBeenCalled();
  });

  for (const effect of ['read', 'mutation'] as const) {
    for (const raw of [
      new Error('secret vendor response'),
      { payload: 'secret vendor response' },
    ]) {
      const category = raw instanceof Error ? 'thrown-error' : 'thrown-non-error';
      const fallback = effect === 'read' ? 'faulty' : 'outcome-unknown';
      const rows: {
        label: string;
        classify?: () => unknown;
        kind: string;
        evidence: boolean;
        category: string;
      }[] = [
        { label: 'absent', kind: fallback, evidence: false, category },
        { label: 'declined', classify: () => undefined, kind: fallback, evidence: false, category },
        {
          label: 'rejected-promise',
          classify: () => Promise.reject(new Error('secret async classifier')),
          kind: fallback,
          evidence: false,
          category: 'classifier-failed',
        },
        ...[
          null,
          'bad',
          { kind: 'invalid' },
          { kind: 'faulty', notApplied: false },
          { kind: 'outcome-unknown', notApplied: true },
          Promise.resolve({ kind: 'faulty' }),
          { kind: 'faulty', then() {} },
          {
            get kind() {
              throw new Error('secret');
            },
          },
          {
            kind: 'faulty',
            get notApplied() {
              throw new Error('secret');
            },
          },
          {
            kind: 'faulty',
            get then() {
              throw new Error('secret');
            },
          },
        ].map((invalid, index) => ({
          label: `invalid-${String(index)}`,
          classify: () => invalid,
          kind: fallback,
          evidence: false,
          category: 'classifier-failed',
        })),
        {
          label: 'throws',
          classify: () => {
            throw raw;
          },
          kind: fallback,
          evidence: false,
          category: 'classifier-failed',
        },
        ...(['unavailable', 'rejected', 'faulty'] as const).flatMap((kind) =>
          [false, true].map((evidence) => ({
            label: `${kind}-${String(evidence)}`,
            classify: () => (evidence ? { kind, notApplied: true } : { kind }),
            kind: effect === 'mutation' && !evidence ? fallback : kind,
            evidence: effect === 'mutation' && evidence,
            category,
          })),
        ),
        {
          label: 'unknown',
          classify: () => ({ kind: 'outcome-unknown' }),
          kind: fallback,
          evidence: false,
          category: effect === 'read' ? 'classifier-failed' : category,
        },
      ];
      test.each(rows)(`${effect}/${category}: $label`, async (row) => {
        const { call, warn, error } = setup(effect);
        const options =
          row.classify === undefined
            ? call
            : { ...call, classify: row.classify as () => ProviderFailureState };
        const caught: unknown = await invokeProvider(options, () => {
          throw raw;
        }).catch((value: unknown) => value);
        expect(caught).toMatchObject({
          kind: row.kind,
          notApplied: row.evidence,
          causeCategory: row.category,
        });
        expect(JSON.stringify(caught)).not.toContain('secret');
        const log = row.kind === 'unavailable' || row.kind === 'rejected' ? warn : error;
        expect(log).toHaveBeenCalledExactlyOnceWith(
          'provider call failed',
          expect.objectContaining({
            provider: 'example',
            operation: 'quote.create',
            provider_failure_kind: row.kind,
            not_applied: row.evidence,
            cause_category: row.category,
          }),
        );
        expect(warn.mock.calls.length + error.mock.calls.length).toBe(1);
        expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
      });
    }

    test.each(['timeout', 'aborted', 'already-aborted'] as const)(
      `${effect}: independent %s gate, ignores cooperative cancellation`,
      async (cause) => {
        vi.useFakeTimers();
        const { call, warn, error } = setup(effect);
        const caller = new AbortController();
        if (cause === 'already-aborted') caller.abort(new Error('secret abort'));
        const classify = vi.fn();
        const fn = vi.fn(
          (receivedSignal: AbortSignal) =>
            new Promise<never>(() => {
              expect(receivedSignal).toBeInstanceOf(AbortSignal);
            }),
        );
        const caught = invokeProvider({ ...call, signal: caller.signal, classify }, fn).catch(
          (value: unknown) => value,
        );
        if (cause === 'timeout') await vi.advanceTimersByTimeAsync(100);
        else caller.abort(new Error('secret abort'));
        expect(await caught).toMatchObject({
          kind: effect === 'read' ? 'unavailable' : 'outcome-unknown',
          notApplied: false,
          causeCategory: cause === 'timeout' ? 'timeout' : 'aborted',
        });
        expect(fn).toHaveBeenCalledTimes(cause === 'already-aborted' ? 0 : 1);
        if (fn.mock.calls[0] !== undefined) expect(fn.mock.calls[0][0].aborted).toBe(true);
        expect(classify).not.toHaveBeenCalled();
        expect(warn.mock.calls.length + error.mock.calls.length).toBe(1);
        expect(vi.getTimerCount()).toBe(0);
      },
    );

    test.each(['resolve', 'reject'] as const)(
      `${effect}: observes late %s after timeout without second logging/classification`,
      async (late) => {
        vi.useFakeTimers();
        const { call, warn, error } = setup(effect);
        let resolveLate: (value: number) => void = () => {};
        let rejectLate: (reason: unknown) => void = () => {};
        const classify = vi.fn();
        const pending = new Promise<number>((resolve, reject) => {
          resolveLate = resolve;
          rejectLate = reject;
        });
        const caught = invokeProvider({ ...call, classify }, () => pending).catch(
          (value: unknown) => value,
        );
        await vi.advanceTimersByTimeAsync(100);
        expect(await caught).toBeInstanceOf(ProviderFailure);
        if (late === 'resolve') resolveLate(1);
        else rejectLate(new Error('late secret'));
        await Promise.resolve();
        expect(classify).not.toHaveBeenCalled();
        expect(warn.mock.calls.length + error.mock.calls.length).toBe(1);
      },
    );
  }

  test.each(['read', 'mutation'] as const)(
    'branded pass-through is relabeled, evidence normalized, classifier bypassed (%s)',
    async (effect) => {
      for (const state of [
        { kind: 'unavailable' },
        { kind: 'rejected', notApplied: true },
        { kind: 'faulty' },
        { kind: 'outcome-unknown' },
      ] as const) {
        const original = new ProviderFailure({
          provider: 'other',
          operation: 'other.call',
          ...state,
          causeCategory: 'invalid-response',
        });
        const classify = vi.fn();
        const caught: unknown = await invokeProvider({ ...setup(effect).call, classify }, () =>
          Promise.reject(original),
        ).catch((value: unknown) => value);
        expect(caught).not.toBe(original);
        expect(caught).toMatchObject({
          provider: 'example',
          operation: 'quote.create',
          causeCategory: 'invalid-response',
          notApplied: effect === 'mutation' && 'notApplied' in state,
          kind:
            effect === 'read'
              ? state.kind === 'outcome-unknown'
                ? 'faulty'
                : state.kind
              : 'notApplied' in state
                ? state.kind
                : 'outcome-unknown',
        });
        expect(classify).not.toHaveBeenCalled();
      }
    },
  );

  test('throwing logger never replaces failure or receives raw error', async () => {
    const { call, error } = setup();
    error.mockImplementation(() => {
      throw new Error('sink failed');
    });
    await expect(
      invokeProvider(call, () => Promise.reject(new Error('raw secret'))),
    ).rejects.toMatchObject({ kind: 'faulty', causeCategory: 'thrown-error' });
    expect(error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(error.mock.calls)).not.toContain('raw secret');
  });

  test('real Logger supplies service and ambient context; varying payloads do not alter labels', async () => {
    const sink = createMemorySink();
    const log = createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink,
    });
    for (const payload of ['private-user-one', 'private-user-two']) {
      await runWithContext(
        { request_id: 'request-test', correlation_id: 'correlation-test' },
        async () => {
          await expect(
            invokeProvider({ ...setup().call, log }, () => Promise.reject({ payload })),
          ).rejects.toMatchObject({ provider: 'example', operation: 'quote.create' });
        },
      );
    }
    expect(sink.records).toHaveLength(2);
    expect(sink.records[0]).toMatchObject({
      service_name: 'fixora-api',
      service_version: 'test',
      environment: 'development',
      request_id: 'request-test',
      provider: 'example',
      operation: 'quote.create',
    });
    expect(JSON.stringify(sink.records)).not.toContain('private-user');
  });
});
