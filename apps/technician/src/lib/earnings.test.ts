import type { ApiResult } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  EARNINGS_OPERATIONS,
  type EarningsView,
  PAYOUT_STATUS_COPY,
  earningsDisplay,
  historyOf,
  isEarningsRefusal,
  loadEarnings,
  payoutStatusCopy,
  watchConnectivity,
} from './earnings';

const COMPANY = '33333333-3333-4333-8333-333333333333';
const view: EarningsView = {
  contractorId: COMPANY,
  asOf: '2030-01-05T15:00:00Z',
  hasMore: false,
  jobs: [{ workOrderId: 'w1', completedAt: '2030-01-04T15:00:00Z', payouts: [] }],
};

describe('loadEarnings (FIX-TECH-013 D-8)', () => {
  it('asks the one read for the company it names and copies only the fields the screen uses', async () => {
    const asked: unknown[] = [];
    const api = {
      call: (operationId: string, input: unknown) => {
        asked.push([operationId, input]);
        return Promise.resolve({
          ok: true,
          status: 200,
          replayed: false,
          correlationId: 'c',
          data: {
            contractor_id: COMPANY,
            as_of: '2030-01-05T15:00:00Z',
            has_more: true,
            jobs: [
              {
                work_order_id: 'w1',
                completed_at: '2030-01-04T15:00:00Z',
                payouts: [{ status: 'PAID', status_changed_at: '2030-01-05T10:00:00Z' }],
                // a field the contract does not have is never kept (an amount could not be shown)
                amount: { amount_minor: 100, currency: 'USD' },
              },
            ],
          },
        });
      },
    } as unknown as Parameters<typeof loadEarnings>[0];
    const answer = await loadEarnings(api, COMPANY, 'corr');
    expect(asked).toEqual([
      ['getMyEarnings', { params: { contractorId: COMPANY }, correlationId: 'corr' }],
    ]);
    expect(answer.ok && answer.data).toEqual({
      contractorId: COMPANY,
      asOf: '2030-01-05T15:00:00Z',
      hasMore: true,
      jobs: [
        {
          workOrderId: 'w1',
          completedAt: '2030-01-04T15:00:00Z',
          payouts: [{ status: 'PAID', statusChangedAt: '2030-01-05T10:00:00Z' }],
        },
      ],
    });
    expect(JSON.stringify(answer.ok && answer.data)).not.toMatch(/amount|USD/);
    expect(EARNINGS_OPERATIONS).toEqual(['getMyEarnings']);
  });

  it('passes a failure through untouched', async () => {
    const failure = { ok: false, status: 503 } as unknown as ApiResult<never>;
    const api = { call: () => Promise.resolve(failure) } as unknown as Parameters<
      typeof loadEarnings
    >[0];
    expect(await loadEarnings(api, COMPANY, 'c')).toBe(failure);
  });
});

describe('payout status words (D-10)', () => {
  it('every state Commerce records has words that name the company, never an amount or a time promise', () => {
    expect(Object.keys(PAYOUT_STATUS_COPY).sort()).toEqual(
      ['ELIGIBLE', 'FAILED', 'HOLD', 'NOT_ELIGIBLE', 'PAID', 'RELEASED', 'RELEASE_PENDING'].sort(),
    );
    for (const copy of Object.values(PAYOUT_STATUS_COPY)) {
      expect(copy.words).not.toMatch(/\$|\d|today|tomorrow|soon|days/i);
    }
    expect(payoutStatusCopy('PAID')).toEqual({
      words: 'Paid to your company',
      tone: 'ready',
      known: true,
    });
  });

  it('an unknown state is "Status not known", never a guess; a prototype key is unknown too', () => {
    expect(payoutStatusCopy('SOMETHING_NEW')).toMatchObject({
      words: 'Status not known',
      known: false,
    });
    expect(payoutStatusCopy('toString').known).toBe(false);
  });
});

describe('earningsDisplay (D-11): stale is shown as stale, never as current', () => {
  const ok = { phase: 'success' as const, view };
  const failed = (
    state:
      | 'unavailable'
      | 'offline'
      | 'forbidden'
      | 'not_found'
      | 'session_expired'
      | 'account_restricted',
  ) => ({
    phase: 'error' as const,
    state,
    correlationId: 'corr',
  });

  it('current only when the latest read succeeded and the device is online', () => {
    expect(earningsDisplay({ latest: ok, lastGood: view, online: true })).toEqual({
      kind: 'current',
      view,
    });
    expect(earningsDisplay({ latest: ok, lastGood: view, online: false })).toEqual({
      kind: 'stale',
      view,
      reason: 'offline',
    });
  });

  it('a failed re-read after a good one keeps the earlier list, marked stale with the reason', () => {
    expect(
      earningsDisplay({ latest: failed('unavailable'), lastGood: view, online: true }),
    ).toEqual({ kind: 'stale', view, reason: 'read_failed' });
    expect(earningsDisplay({ latest: failed('offline'), lastGood: view, online: false })).toEqual({
      kind: 'stale',
      view,
      reason: 'offline',
    });
    // a re-read in flight is "checking", not current
    expect(earningsDisplay({ latest: { phase: 'loading' }, lastGood: view, online: true })).toEqual(
      { kind: 'stale', view, reason: 'checking' },
    );
  });

  it('a refusal never shows an earlier list; with no earlier list a failure is its own state', () => {
    for (const state of [
      'forbidden',
      'not_found',
      'session_expired',
      'account_restricted',
    ] as const) {
      expect(earningsDisplay({ latest: failed(state), lastGood: view, online: true })).toEqual({
        kind: 'error',
        state,
        correlationId: 'corr',
      });
    }
    expect(
      earningsDisplay({ latest: failed('unavailable'), lastGood: undefined, online: true }),
    ).toEqual({ kind: 'error', state: 'unavailable', correlationId: 'corr' });
    expect(
      earningsDisplay({ latest: { phase: 'loading' }, lastGood: undefined, online: true }),
    ).toEqual({ kind: 'loading' });
  });
});

describe('watchConnectivity (D-11): a reconnect re-reads, going offline marks stale', () => {
  it('calls the handlers on the browser events and stops cleanly', () => {
    const handlers = new Map<string, () => void>();
    const target = {
      addEventListener: (type: string, fn: () => void) => handlers.set(type, fn),
      removeEventListener: (type: string) => handlers.delete(type),
    } as unknown as Window;
    const seen: string[] = [];
    const stop = watchConnectivity(target, {
      onOnline: () => {
        seen.push('online');
      },
      onOffline: () => {
        seen.push('offline');
      },
    });
    handlers.get('offline')?.();
    handlers.get('online')?.();
    expect(seen).toEqual(['offline', 'online']);
    stop();
    expect(handlers.size).toBe(0);
    // no window (server render): nothing to watch, nothing thrown
    expect(() => {
      watchConnectivity(undefined, { onOnline: () => 0, onOffline: () => 0 })();
    }).not.toThrow();
  });
});

describe('isEarningsRefusal (review nit 4): the one refusal set of the display and the kept list', () => {
  it('forbidden, not found, an expired session and a restricted account are refusals', () => {
    for (const state of [
      'forbidden',
      'not_found',
      'session_expired',
      'account_restricted',
    ] as const)
      expect(isEarningsRefusal(state)).toBe(true);
  });

  it('a failure to answer is not a refusal (the earlier list is kept, marked stale)', () => {
    for (const state of ['unavailable', 'offline'] as const)
      expect(isEarningsRefusal(state)).toBe(false);
  });
});

describe('finished jobs as a history', () => {
  const job = (workOrderId: string, completedAt: string) => ({
    workOrderId,
    completedAt,
    payouts: [],
  });
  it('newest first whatever the order, under the month of each', () => {
    const months = historyOf([
      job('a', '2030-01-10T18:00:00Z'),
      job('b', '2030-02-10T18:00:00Z'),
      job('c', '2030-01-20T18:00:00Z'),
    ]);
    expect(months.map((m) => [m.name, m.jobs.map((j) => j.workOrderId)])).toEqual([
      ['February 2030', ['b']],
      ['January 2030', ['c', 'a']],
    ]);
  });
  it('a date that does not parse is kept, at the end', () => {
    const months = historyOf([job('x', 'soon'), job('a', '2030-01-10T18:00:00Z')]);
    expect(months.map((m) => m.name)).toEqual(['January 2030', 'Date unavailable']);
  });
  it('nothing finished is no month', () => {
    expect(historyOf([])).toEqual([]);
  });
});
