import { BROWSER_SIGN_IN_ALERTS, type BrowserSignInReport } from '@fixora/platform-auth';
import type { Database } from '@fixora/platform-database';
import { createLogger, createMemorySink, createTelemetry } from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { describe, expect, test } from 'vitest';

import { createBrowserSignInReports } from './browser-sign-in-reports.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const identity = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;
const fault: BrowserSignInReport = { app: 'homeowner', step: 'code_send', kind: 'unavailable' };

/** The statements the reports cause, over a database that answers as a test says. */
function setUp() {
  const sink = createMemorySink();
  const exporter = createMemoryExporter();
  const state = {
    at: 0,
    answer: (): Promise<void> => Promise.resolve(),
    /** `<open or renew> <app>` of each statement, in order. */
    asked: [] as string[],
    values: [] as (readonly unknown[])[],
    open: 0,
    most: 0,
  };
  const tx = {
    query: (text: string, values: readonly unknown[]) => {
      const verb = text.startsWith('INSERT') ? 'open' : 'renew';
      state.asked.push(`${verb} ${String(values[0]).replace('browser-sign-in-', '')}`);
      state.values.push(values);
      return Promise.resolve({ rowCount: 1, rows: [{ last_error_code: values[4] }] });
    },
  };
  const database = {
    transaction: async (work: (one: typeof tx) => Promise<unknown>) => {
      state.open += 1;
      state.most = Math.max(state.most, state.open);
      try {
        const made = await work(tx);
        await state.answer();
        return made;
      } finally {
        state.open -= 1;
      }
    },
  } as unknown as Database;
  const take = createBrowserSignInReports({
    database,
    logger: createLogger({ identity, sink, level: 'info' }),
    telemetry: createTelemetry({ identity, exporter }),
    now: () => state.at,
  });
  const settle = () => new Promise((done) => setImmediate(done));
  /** One report at a minute, and all it causes. */
  const at = async (minute: number, report: Partial<BrowserSignInReport> = {}) => {
    state.at = minute * MINUTE;
    take({ ...fault, ...report });
    await settle();
  };
  return { state, take, at, settle, sink, exporter };
}

describe('the reports of failed browser sign-ins', () => {
  test('one fault moves the time of an open record, and the third within the hour opens one', async () => {
    const { state, at } = setUp();
    await at(0);
    expect(state.asked).toEqual(['renew homeowner']);
    await at(1);
    expect(state.asked).toEqual(['renew homeowner']);
    // the renewal two minutes ago does not hold the opening back
    await at(2);
    expect(state.asked).toEqual(['renew homeowner', 'open homeowner']);
  });

  test('three faults that do not fall into one hour open nothing', async () => {
    const { state, at } = setUp();
    for (const minute of [0, 40, 80, 120]) await at(minute);
    expect(state.asked).toEqual(Array(4).fill('renew homeowner'));
  });

  test('a flood of another kind pushes no fault out', async () => {
    const { state, take, at, settle } = setUp();
    for (let turn = 0; turn < 5_000; turn += 1) take({ ...fault, kind: 'rate_limited' });
    await settle();
    expect(state.asked).toEqual([]);
    for (const minute of [1, 2, 3]) await at(minute);
    expect(state.asked).toContain('open homeowner');
  });

  test('a flood of faults makes at most one opening in ten minutes, and one renewal before it', async () => {
    const { state, take, settle, sink } = setUp();
    for (let second = 0; second < 3_600; second += 1) {
      state.at = second * 1_000;
      take(fault);
      if (second % 60 === 0) await settle();
    }
    await settle();
    expect(state.asked).toEqual(['renew homeowner', ...Array<string>(6).fill('open homeowner')]);
    expect(state.most).toBe(1);
    expect(sink.records).toHaveLength(6);
  });

  test('being limited, a refused sending and a passkey are counted and logged, and touch no record', async () => {
    const { state, at, sink, exporter } = setUp();
    for (const minute of [0, 1, 2]) {
      await at(minute, { kind: 'rate_limited' });
      await at(minute, { kind: 'send_refused' });
      await at(minute, { step: 'passkey', kind: 'not_supported' });
    }
    expect(state.asked).toEqual([]);
    expect(sink.records.map((line) => line.failure)).toEqual([
      'rate_limited',
      'send_refused',
      'not_supported',
    ]);
    expect(
      exporter.records.filter(
        (one) => 'labels' in one && one.name === 'auth.browser_sign_in.failures',
      ),
    ).toHaveLength(9);
  });

  test('each app is on its own', async () => {
    const { state, at } = setUp();
    await at(0);
    await at(1, { app: 'contractor' });
    await at(2, { app: 'technician' });
    expect(state.asked).toEqual(['renew homeowner', 'renew contractor', 'renew technician']);
    await at(3);
    await at(4);
    expect(state.asked.slice(3)).toEqual(['open homeowner']);
  });

  test('the record names nobody, and each opening has a correlation id made here', async () => {
    const { state, at } = setUp();
    for (const minute of [0, 1, 2, 13]) await at(minute);
    const opened = state.values.filter((_values, n) => state.asked[n] === 'open homeowner');
    expect(opened).toHaveLength(2);
    const { jobType, jobId, code } = BROWSER_SIGN_IN_ALERTS.homeowner;
    for (const values of opened) {
      expect(values.slice(0, 6)).toEqual([jobType, jobId, null, null, code, 1]);
      expect(values[7]).toMatch(/^[0-9a-f-]{36}$/);
    }
    expect(opened[0]?.[7]).not.toBe(opened[1]?.[7]);
  });

  test('a line says how many reports came since the one before it', async () => {
    const { at, sink } = setUp();
    for (const minute of [0, 1, 2, 11]) await at(minute);
    expect(sink.records).toEqual([
      expect.objectContaining({
        level: 'warn',
        app: 'homeowner',
        failure: 'unavailable',
        reports: 1,
      }),
      expect.objectContaining({ reports: 3 }),
    ]);
  });

  test('a database that is down is asked again after a minute, not with each report', async () => {
    const { state, at, sink } = setUp();
    state.answer = () => Promise.reject(new Error('needle'));
    for (const minute of [0, 0.1, 0.2, 0.3, 0.4]) await at(minute);
    expect(state.asked).toEqual(['renew homeowner', 'open homeowner']);
    state.answer = () => Promise.resolve();
    await at(1.5);
    await at(1.6);
    expect(state.asked).toEqual(['renew homeowner', 'open homeowner', 'open homeowner']);
    expect(JSON.stringify(sink.records)).not.toContain('needle');
  });

  test('a database that never answers delays nothing and is asked once', async () => {
    const { state, take, settle } = setUp();
    state.answer = () => new Promise(() => undefined);
    for (let turn = 0; turn < 50; turn += 1) take(fault);
    state.at = DAY;
    for (let turn = 0; turn < 50; turn += 1) take(fault);
    await settle();
    expect(state.asked).toEqual(['renew homeowner']);
  });

  test('faults that come while a statement runs open the record when it ends', async () => {
    const { state, take, settle } = setUp();
    let end = (): void => undefined;
    state.answer = () =>
      new Promise((done) => {
        end = done;
      });
    for (let turn = 0; turn < 3; turn += 1) take(fault);
    await settle();
    expect(state.asked).toEqual(['renew homeowner']);
    end();
    await settle();
    expect(state.asked).toEqual(['renew homeowner', 'open homeowner']);
  });

  test('a report is taken without an error when the log or the count fails', () => {
    const broken = () => {
      throw new Error('broken');
    };
    const take = createBrowserSignInReports({
      database: {} as Database,
      logger: { warn: broken } as never,
      telemetry: { counter: () => ({ add: broken }) } as never,
    });
    expect(() => {
      take(fault);
    }).not.toThrow();
  });
});
