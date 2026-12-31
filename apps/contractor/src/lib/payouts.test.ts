import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  CSV_HEADER,
  PAYOUT_STATUS_WORDS,
  UNFINISHED_JOB_WORDS,
  UNKNOWN_STATUS_WORDS,
  type PayoutReport,
  amountText,
  csvCell,
  moneyInWords,
  nextLastGood,
  payoutsCsv,
  payoutsDisplay,
  payoutsFileName,
  readPayouts,
  watchConnectivity,
} from './payouts';

interface Schema {
  readonly enum?: string[];
  readonly items?: Schema;
  readonly properties?: Record<string, Schema>;
}
const CONTRACT = JSON.parse(
  readFileSync(
    join(import.meta.dirname, '../../../../contracts/generated/api/openapi.json'),
    'utf8',
  ),
) as { components: { schemas: Record<string, Schema> } };
const STATUSES =
  CONTRACT.components.schemas.ContractorPayoutsV2Response?.properties?.payouts?.items?.properties
    ?.status?.enum ?? [];

const ORG = '33333333-3333-4333-8333-333333333333';
const P1 = '44444444-4444-4444-8444-444444444441';
const P2 = '44444444-4444-4444-8444-444444444442';
const W1 = '66666666-6666-4666-8666-666666666661';
const payout = (over: Record<string, unknown> = {}) => ({
  payout_id: P1,
  work_order_id: W1,
  status: 'HOLD',
  status_changed_at: '2026-11-30T10:00:00.000Z',
  recorded_at: '2026-11-29T09:00:00.000Z',
  amount: { amount_minor: 8_200, currency: 'USD' },
  ...over,
});
const body = (over: Record<string, unknown> = {}) => ({
  contractor_id: ORG,
  as_of: '2026-12-01T14:05:09.123Z',
  has_more: false,
  payouts: [payout()],
  ...over,
});
const good = (): PayoutReport => {
  const report = readPayouts(body(), ORG);
  if (report === undefined) throw new Error('fixture unreadable');
  return report;
};

describe('an amount on the page', () => {
  it('US dollars have their sign, any other currency its code', () => {
    expect(moneyInWords('40.50', 'USD')).toBe('$40.50');
    expect(moneyInWords('1250.00', 'USD')).toBe('$1,250.00');
    expect(moneyInWords('1234567.05', 'USD')).toBe('$1,234,567.05');
    expect(moneyInWords('40.50', 'CAD')).toBe('40.50 CAD');
  });
});

describe('the status words are pinned to the contract (D-10)', () => {
  it('names every payout state of the contract and nothing else, each with words', () => {
    expect(STATUSES.length).toBeGreaterThan(0);
    expect(Object.keys(PAYOUT_STATUS_WORDS)).toEqual(STATUSES);
    for (const words of Object.values(PAYOUT_STATUS_WORDS)) expect(words.length).toBeGreaterThan(0);
  });
});

describe('amountText: the exact decimal text, never float arithmetic', () => {
  it('formats whole minor units of USD', () => {
    expect(amountText({ amount_minor: 8_200, currency: 'USD' })).toBe('82.00');
    expect(amountText({ amount_minor: 5, currency: 'USD' })).toBe('0.05');
    expect(amountText({ amount_minor: 12_345_678, currency: 'USD' })).toBe('123456.78');
  });

  it('refuses an unsupported currency, a fraction, zero, a negative or a non-number', () => {
    expect(amountText({ amount_minor: 100, currency: 'EUR' })).toBeUndefined();
    expect(amountText({ amount_minor: 1.5, currency: 'USD' })).toBeUndefined();
    expect(amountText({ amount_minor: 0, currency: 'USD' })).toBeUndefined();
    expect(amountText({ amount_minor: -100, currency: 'USD' })).toBeUndefined();
    expect(amountText({ amount_minor: '100', currency: 'USD' })).toBeUndefined();
    expect(amountText(undefined)).toBeUndefined();
  });
});

describe('readPayouts: the answer, or nothing (D-10)', () => {
  it('copies each row: words, amount, times', () => {
    const report = good();
    expect(report.asOfText).toBe('Dec 1, 2026, 2:05 PM UTC');
    expect(report.rows).toEqual([
      {
        payoutId: P1,
        workOrderId: W1,
        status: 'HOLD',
        words: 'Waiting for Fixora to release it',
        amount: '82.00',
        currency: 'USD',
        statusChangedAt: '2026-11-30T10:00:00.000Z',
        statusChangedText: 'Nov 30, 2026, 10:00 AM UTC',
        recordedAt: '2026-11-29T09:00:00.000Z',
        recordedText: 'Nov 29, 2026, 9:00 AM UTC',
      },
    ]);
  });

  it("refuses another company's answer, a state that is no code, a bad amount, a bad time or id", () => {
    expect(readPayouts(body({ contractor_id: P2 }), ORG)).toBeUndefined();
    for (const status of [undefined, null, 7, '', 'settled', '=1+1', 'A'.repeat(65)]) {
      expect(readPayouts(body({ payouts: [payout({ status })] }), ORG)).toBeUndefined();
    }
    expect(
      readPayouts(
        body({ payouts: [payout({ amount: { amount_minor: 1, currency: 'EUR' } })] }),
        ORG,
      ),
    ).toBeUndefined();
    expect(
      readPayouts(body({ payouts: [payout({ recorded_at: 'yesterday' })] }), ORG),
    ).toBeUndefined();
    expect(readPayouts(body({ payouts: [payout({ payout_id: '=1+1' })] }), ORG)).toBeUndefined();
    expect(readPayouts(body({ has_more: 'no' }), ORG)).toBeUndefined();
    expect(readPayouts(null, ORG)).toBeUndefined();
  });

  it('FIX-COM-005 box 4: a decision about an unfinished job, without any amount of the homeowner; an older answer has none', () => {
    const job = (over: Record<string, unknown> = {}) => ({
      work_order_id: W1,
      outcome: 'CHARGED',
      decided_at: '2026-11-30T10:00:00.000Z',
      ...over,
    });
    const jobs = (...list: unknown[]) =>
      readPayouts(body({ unfinished_jobs: list }), ORG)?.unfinishedJobs;
    expect(readPayouts(body(), ORG)?.unfinishedJobs).toEqual([]);
    const plain = {
      workOrderId: W1,
      outcome: 'CHARGED',
      decidedAt: '2026-11-30T10:00:00.000Z',
      decidedText: 'Nov 30, 2026, 10:00 AM UTC',
    };
    expect(jobs(job(), job({ outcome: 'BEING_CHECKED' }))).toEqual([
      plain,
      { ...plain, outcome: 'BEING_CHECKED' },
    ]);
    // an API older than this app sends what the homeowner was charged and got back: it is not kept
    const usd = { amount_minor: 4_000, currency: 'USD' };
    expect(jobs(job({ amount: usd, given_back: usd }))).toEqual([plain]);
    for (const over of [
      { outcome: 'LATER' },
      { outcome: 'toString' },
      { decided_at: 'yesterday' },
      { work_order_id: '=1+1' },
    ]) {
      expect(jobs(job(over)), JSON.stringify(over)).toBeUndefined();
    }
    // the words are the contract's outcomes
    const outcomes =
      CONTRACT.components.schemas.ContractorPayoutsV2Response?.properties?.unfinished_jobs?.items
        ?.properties?.outcome?.enum ?? [];
    expect(Object.keys(UNFINISHED_JOB_WORDS).sort()).toEqual([...outcomes].sort());
  });

  it('G-COM-005-16: the jobs whose pay waits are read whole or not at all', () => {
    const job = (over: Record<string, unknown> = {}) => ({
      work_order_id: '0a1b2c3d-4e5f-4a6b-8c7d-000000000901',
      since: '2026-11-30T10:00:00.000Z',
      ...over,
    });
    const report = readPayouts(body({ pay_waiting: [job()] }), ORG);
    expect(report?.payWaiting.map((r) => r.sinceText)).toEqual(['Nov 30, 2026, 10:00 AM UTC']);
    // an API older than this app sends no such list
    expect(readPayouts(body(), ORG)?.payWaiting).toEqual([]);
    for (const bad of [
      [job({ work_order_id: 'x' })],
      [job({ since: 'soon' })],
      [null],
      'x',
      null,
    ]) {
      expect(readPayouts(body({ pay_waiting: bad }), ORG)).toBeUndefined();
    }
  });

  it('a state this app does not know keeps its row: "Status not known", the code and the amount', () => {
    expect(Object.values(PAYOUT_STATUS_WORDS)).not.toContain(UNKNOWN_STATUS_WORDS);
    const report = readPayouts(
      body({ payouts: [payout({ status: 'ON_REVIEW' }), payout({ payout_id: P2 })] }),
      ORG,
    );
    expect(report?.rows.map((row) => [row.status, row.words, row.amount])).toEqual([
      ['ON_REVIEW', 'Status not known', '82.00'],
      ['HOLD', 'Waiting for Fixora to release it', '82.00'],
    ]);
    if (report === undefined) throw new Error('unreadable');
    expect(payoutsCsv(report)).toContain('"Status not known","ON_REVIEW","82.00","USD"');
  });

  it('an empty list is a real answer: no payout recorded (G-COM-002-6)', () => {
    expect(readPayouts(body({ payouts: [] }), ORG)?.rows).toEqual([]);
  });
});

describe('payoutsDisplay: stale is shown as stale, never as current (D-9)', () => {
  const ok = { phase: 'success', data: body() } as const;
  it('a readable answer online is current; offline it is stale', () => {
    expect(
      payoutsDisplay({ latest: ok, lastGood: undefined, online: true, contractorId: ORG }).kind,
    ).toBe('current');
    expect(
      payoutsDisplay({ latest: ok, lastGood: undefined, online: false, contractorId: ORG }),
    ).toMatchObject({ kind: 'stale', reason: 'offline' });
  });

  it('a failed re-read after a good answer keeps the report, marked stale; with none it is the failure', () => {
    const failed = { phase: 'error', state: 'unavailable', reference: 'corr-1' } as const;
    expect(
      payoutsDisplay({ latest: failed, lastGood: good(), online: true, contractorId: ORG }),
    ).toMatchObject({ kind: 'stale', reason: 'read_failed' });
    expect(
      payoutsDisplay({ latest: failed, lastGood: undefined, online: true, contractorId: ORG }),
    ).toEqual({ kind: 'failed', state: 'unavailable', reference: 'corr-1' });
  });

  it('a re-read in flight shows the last report as checking, never as current', () => {
    expect(
      payoutsDisplay({
        latest: { phase: 'loading' },
        lastGood: good(),
        online: true,
        contractorId: ORG,
      }),
    ).toMatchObject({ kind: 'stale', reason: 'checking' });
  });

  it('a refusal drops any earlier report', () => {
    for (const state of [
      'forbidden',
      'not_found',
      'session_expired',
      'account_restricted',
    ] as const) {
      expect(
        payoutsDisplay({
          latest: { phase: 'error', state },
          lastGood: good(),
          online: true,
          contractorId: ORG,
        }),
      ).toEqual({ kind: 'refused' });
    }
  });

  it('an answer out of contract is unreadable, nothing of it shown', () => {
    expect(
      payoutsDisplay({
        latest: { phase: 'success', data: body({ contractor_id: P2 }) },
        lastGood: undefined,
        online: true,
        contractorId: ORG,
      }),
    ).toEqual({ kind: 'unreadable' });
  });
});

describe('the kept report (review m3, m4)', () => {
  it('an unreadable answer clears the kept report, so a later failure shows no earlier report', () => {
    const cleared = nextLastGood(
      good(),
      { phase: 'success', data: body({ payouts: [payout({ status: 'no code' })] }) },
      ORG,
    );
    expect(cleared).toBeUndefined();
    expect(
      payoutsDisplay({
        latest: { phase: 'error', state: 'unavailable' },
        lastGood: cleared,
        online: true,
        contractorId: ORG,
      }).kind,
    ).toBe('failed');
  });

  it('a readable answer replaces it; a failure keeps it; a refusal clears it', () => {
    expect(nextLastGood(undefined, { phase: 'success', data: body() }, ORG)).toEqual(good());
    expect(nextLastGood(good(), { phase: 'error', state: 'unavailable' }, ORG)).toEqual(good());
    expect(nextLastGood(good(), { phase: 'error', state: 'forbidden' }, ORG)).toBeUndefined();
  });

  it("another company's kept report is never kept or shown", () => {
    expect(nextLastGood(good(), { phase: 'loading' }, P2)).toBeUndefined();
    expect(
      payoutsDisplay({
        latest: { phase: 'error', state: 'unavailable' },
        lastGood: good(),
        online: true,
        contractorId: P2,
      }).kind,
    ).toBe('failed');
  });
});

describe('the CSV export (D-7)', () => {
  it('guards every cell a spreadsheet would run as a formula, and quotes every cell', () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe('"\'=HYPERLINK(""http://x"")"');
    expect(csvCell('+1')).toBe('"\'+1"');
    expect(csvCell('-1')).toBe('"\'-1"');
    expect(csvCell('@SUM(A1)')).toBe('"\'@SUM(A1)"');
    expect(csvCell('\t=1')).toBe('"\'\t=1"');
    expect(csvCell('\r=1')).toBe('"\'\r=1"');
    // review option 6: a formula after leading whitespace or quote characters is guarded too
    expect(csvCell(' =1+1')).toBe('"\' =1+1"');
    expect(csvCell('"=1+1')).toBe('"\'""=1+1"');
    expect(csvCell("'+1")).toBe('"\'\'+1"');
    expect(csvCell('\n-1')).toBe('"\'\n-1"');
    expect(csvCell('a=1')).toBe('"a=1"');
    expect(csvCell('82.00')).toBe('"82.00"');
    expect(csvCell('a "b", c')).toBe('"a ""b"", c"');
  });

  it('holds exactly the rows of the report, in order, with the time Fixora answered; CRLF lines', () => {
    const report = readPayouts(
      body({
        payouts: [
          payout(),
          payout({ payout_id: P2, status: 'PAID', amount: { amount_minor: 1, currency: 'USD' } }),
        ],
      }),
      ORG,
    );
    if (report === undefined) throw new Error('unreadable');
    const csv = payoutsCsv(report);
    expect(csv.endsWith('\r\n')).toBe(true);
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe('"Report as of (UTC)","2026-12-01T14:05:09.123Z"');
    expect(lines[1]).toBe(CSV_HEADER.map((h) => `"${h}"`).join(','));
    expect(lines[2]).toBe(
      `"Payout","${P1}","${W1}","Waiting for Fixora to release it","HOLD","82.00","USD","2026-11-30T10:00:00.000Z","2026-11-29T09:00:00.000Z"`,
    );
    expect(lines[3]).toContain('"Paid to your company","PAID","0.01","USD"');
    expect(lines).toHaveLength(5);
    expect(payoutsFileName(report)).toBe('fixora-payouts-2026-12-01.csv');
  });

  it('box 5: holds the rows of the two other lists after the payouts, by kind, never with an amount', () => {
    const read = readPayouts(
      body({
        pay_waiting: [{ work_order_id: W1, since: '2026-11-30T10:00:00.000Z', amount: 4_000 }],
        unfinished_jobs: [
          {
            work_order_id: W1,
            outcome: 'CHARGED',
            decided_at: '2026-11-28T10:00:00.000Z',
            // an API older than this app still sends it
            amount: { amount_minor: 4_000, currency: 'USD' },
          },
        ],
      }),
      ORG,
    );
    if (read === undefined) throw new Error('unreadable');
    const lines = payoutsCsv(read).trimEnd().split('\r\n');
    expect(lines).toHaveLength(3 + read.rows.length + 1);
    expect(lines.slice(-2)).toEqual([
      `"Pay on hold","","${W1}","Waiting for Fixora","","","","2026-11-30T10:00:00.000Z",""`,
      `"Job that ended unfinished","","${W1}","The homeowner was charged","CHARGED","","","2026-11-28T10:00:00.000Z",""`,
    ]);
    expect(lines.slice(-2).join()).not.toMatch(/40\.00|4000|USD/);
    for (const line of lines.slice(1)) expect(line.split('","')).toHaveLength(CSV_HEADER.length);
  });

  it('the injection guard holds for the cells of the two other lists too', () => {
    const csv = payoutsCsv({
      ...good(),
      rows: [],
      payWaiting: [{ workOrderId: '=1+1', since: '+2', sinceText: '' }],
      unfinishedJobs: [{ workOrderId: '@a', outcome: 'CHARGED', decidedAt: '-3', decidedText: '' }],
    });
    for (const cell of ["'=1+1", "'+2", "'@a", "'-3"]) expect(csv).toContain(`"${cell}"`);
  });

  it('every cell of a file starts with a quote, so no cell can begin with a formula character', () => {
    const csv = payoutsCsv(good());
    for (const line of csv.trimEnd().split('\r\n')) {
      for (const cell of line.split('","')) expect(cell.replace(/^"/, '')).not.toMatch(/^[=+\-@]/);
    }
  });
});

describe('watchConnectivity (D-9)', () => {
  it('calls back on online and offline, and stops', () => {
    const listeners = new Map<string, () => void>();
    const target = {
      addEventListener: (name: string, fn: () => void) => listeners.set(name, fn),
      removeEventListener: (name: string) => listeners.delete(name),
    } as unknown as Window;
    const seen: string[] = [];
    const stop = watchConnectivity(target, {
      onOnline: () => seen.push('online'),
      onOffline: () => seen.push('offline'),
    });
    listeners.get('offline')?.();
    listeners.get('online')?.();
    expect(seen).toEqual(['offline', 'online']);
    stop();
    expect(listeners.size).toBe(0);
  });
});
