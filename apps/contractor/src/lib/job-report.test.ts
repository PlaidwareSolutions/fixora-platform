import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  END_REASON_LABEL,
  UNKNOWN_LABEL,
  WORK_ORDER_STATE_LABEL,
  jobReportDisplay,
  readAtText,
  readJobReport,
  workFirst,
} from './job-report';

/** The contract the server publishes (generated from contracts/api/openapi.yaml). */
interface Schema {
  readonly required?: string[];
  readonly properties?: Record<string, Schema>;
}
const CONTRACT = JSON.parse(
  readFileSync(
    join(import.meta.dirname, '../../../../contracts/generated/api/openapi.json'),
    'utf8',
  ),
) as { components: { schemas: Record<string, Schema> } };
const REPORT = CONTRACT.components.schemas.ContractorJobReportResponse;
const reasons = REPORT?.properties?.assignments?.properties?.ended_by_reason?.required ?? [];
const states = REPORT?.properties?.work_orders?.properties?.by_state?.required ?? [];

const ORG = '33333333-3333-4333-8333-333333333333';
const zeros = (keys: readonly string[]) => Object.fromEntries(keys.map((key) => [key, 0]));
const body = (over: Record<string, unknown> = {}) => ({
  contractor_id: ORG,
  as_of: '2026-11-27T14:05:09.123Z',
  assignments: { live: 0, ended_by_reason: zeros(reasons) },
  work_orders: { by_state: zeros(states) },
  ...over,
});

describe('the first steps of a job', () => {
  it('says nobody waits for the technician to take it: a work order comes from an offer they took', () => {
    expect(WORK_ORDER_STATE_LABEL.CREATED).toBe('With the technician, not started yet');
    expect(WORK_ORDER_STATE_LABEL.ACCEPTED).toBe('Started by the technician');
  });
});

describe('the last steps of a job', () => {
  it('waits for the homeowner only until they signed off: the review opens with the sign-off', () => {
    expect(WORK_ORDER_STATE_LABEL.COMPLETED).toBe(
      'Work finished, waiting for the homeowner to confirm',
    );
    expect(WORK_ORDER_STATE_LABEL.CUSTOMER_REVIEW).toBe(
      'Confirmed by the homeowner, not closed yet',
    );
  });
});

describe('the job report labels are pinned to the contract (FIX-CON-009 Part 2, P2-D3)', () => {
  it('names every end reason and every work-order state of the contract, in its order, and nothing else', () => {
    expect(reasons.length).toBe(4);
    expect(states.length).toBe(15);
    expect(Object.keys(END_REASON_LABEL)).toEqual(reasons);
    expect(Object.keys(WORK_ORDER_STATE_LABEL)).toEqual(states);
  });

  it('gives every value a distinct, non-empty label that is not the unknown label', () => {
    for (const table of [END_REASON_LABEL, WORK_ORDER_STATE_LABEL]) {
      const labels = Object.values(table);
      expect(labels.every((label) => label.trim().length > 0 && label !== UNKNOWN_LABEL)).toBe(
        true,
      );
      expect(new Set(labels).size).toBe(labels.length);
    }
  });

  it('uses no word that scores, ranks or judges', () => {
    const words = [...Object.values(END_REASON_LABEL), ...Object.values(WORK_ORDER_STATE_LABEL)];
    for (const label of words) {
      expect(label).not.toMatch(
        /rate|score|rank|best|worst|top|poor|fail|late|slow|good|bad|%|performance|target/i,
      );
    }
  });
});

describe('readJobReport (P2-D2, P2-D4, P2-D5)', () => {
  it('shows every count the server sent under its label, in the contract order, zero included', () => {
    const report = readJobReport(
      body({
        assignments: {
          live: 2,
          ended_by_reason: { ...zeros(reasons), WORK_COMPLETED: 5, STAFF_TAKEOVER: 1 },
        },
        work_orders: { by_state: { ...zeros(states), IN_PROGRESS: 1, CLOSED: 4 } },
      }),
      ORG,
    );
    expect(report).toBeDefined();
    expect(report?.live).toBe(2);
    expect(report?.readAt).toBe('Nov 27, 2026, 2:05 PM UTC');
    expect(report?.asOf).toBe('2026-11-27T14:05:09.123Z');
    expect(report?.ended).toEqual([
      { label: 'Request cancelled', count: 0, known: true },
      { label: 'Taken back by Fixora', count: 1, known: true },
      { label: 'Work completed', count: 5, known: true },
      { label: 'No reason recorded', count: 0, known: true },
    ]);
    expect(report?.byState).toHaveLength(15);
    expect(report?.byState.map((row) => row.label)).toEqual(Object.values(WORK_ORDER_STATE_LABEL));
    expect(report?.byState.find((row) => row.label === 'Closed')?.count).toBe(4);
    expect(report?.byState.find((row) => row.label === 'Work in progress')?.count).toBe(1);
    expect(report?.byState.filter((row) => row.count === 0)).toHaveLength(13);
    expect(report?.nothingYet).toBe(false);
  });

  it('is a real answer, said plainly, when every count is zero', () => {
    const report = readJobReport(body(), ORG);
    expect(report?.nothingYet).toBe(true);
    expect(report?.ended.every((row) => row.count === 0)).toBe(true);
    expect(report?.byState).toHaveLength(15);
  });

  it('is not "nothing yet" when only the live count is non-zero', () => {
    const report = readJobReport(
      body({ assignments: { live: 1, ended_by_reason: zeros(reasons) } }),
      ORG,
    );
    expect(report?.nothingYet).toBe(false);
  });

  it('keeps a key from a newer server as its own unknown row, after the known ones, never dropped, merged or raw', () => {
    const report = readJobReport(
      body({
        assignments: { live: 0, ended_by_reason: { ...zeros(reasons), NEW_REASON: 3 } },
        work_orders: { by_state: { ...zeros(states), ON_HOLD: 2 } },
      }),
      ORG,
    );
    expect(report?.ended).toHaveLength(5);
    expect(report?.ended[4]).toEqual({ label: UNKNOWN_LABEL, count: 3, known: false });
    expect(report?.byState).toHaveLength(16);
    expect(report?.byState[15]).toEqual({ label: UNKNOWN_LABEL, count: 2, known: false });
    // the known rows are untouched by the unknown count
    expect(report?.byState.slice(0, 15).every((row) => row.count === 0)).toBe(true);
    // a company whose only count is under an unknown key has work: it is not "nothing yet"
    expect(report?.nothingYet).toBe(false);
    expect(JSON.stringify(report)).not.toMatch(/ON_HOLD|NEW_REASON/);
  });

  it('refuses an answer with a closed key missing, rather than showing it as zero', () => {
    const partial = Object.fromEntries(states.filter((s) => s !== 'CLOSED').map((s) => [s, 0]));
    expect(readJobReport(body({ work_orders: { by_state: partial } }), ORG)).toBeUndefined();
    const fewer = Object.fromEntries(reasons.filter((r) => r !== 'UNRECORDED').map((r) => [r, 0]));
    expect(
      readJobReport(body({ assignments: { live: 0, ended_by_reason: fewer } }), ORG),
    ).toBeUndefined();
  });

  it.each([
    ['a negative count', { ...zeros(states), CREATED: -1 }],
    ['a fraction', { ...zeros(states), CREATED: 1.5 }],
    ['a number as text', { ...zeros(states), CREATED: '2' }],
    ['an unknown key with no count', { ...zeros(states), ON_HOLD: null }],
    ['a count from the prototype', Object.assign(Object.create({ CREATED: 1 }) as object, {})],
  ])('refuses %s', (_name, byState) => {
    expect(readJobReport(body({ work_orders: { by_state: byState } }), ORG)).toBeUndefined();
  });

  it('refuses another company, an unreadable time, a missing live count and a non-object', () => {
    expect(
      readJobReport(body({ contractor_id: '44444444-4444-4444-8444-444444444444' }), ORG),
    ).toBeUndefined();
    expect(readJobReport(body({ as_of: 'yesterday' }), ORG)).toBeUndefined();
    expect(readJobReport(body({ as_of: '2026-11-27T14:05:00' }), ORG)).toBeUndefined();
    expect(
      readJobReport(body({ assignments: { ended_by_reason: zeros(reasons) } }), ORG),
    ).toBeUndefined();
    expect(readJobReport(null, ORG)).toBeUndefined();
    expect(readJobReport([], ORG)).toBeUndefined();
  });

  it('writes the read time in UTC, converting an offset rather than relabelling it', () => {
    expect(readAtText('2026-11-27T23:30:00-06:00')).toBe('Nov 28, 2026, 5:30 AM UTC');
    expect(readAtText('2026-02-30T10:00:00Z')).toBeUndefined();
    expect(readAtText(42)).toBeUndefined();
  });
});

describe('workFirst: where to look first, not a ranking', () => {
  it('puts the rows with work before the rows at zero, keeps the contract order in both, and drops nothing', () => {
    const row = (label: string, count: number, known = true) => ({ label, count, known });
    const given = [row('a', 0), row('b', 1), row('c', 0), row('d', 9), row('new', 3, false)];
    expect(workFirst(given).map((r) => r.label)).toEqual(['b', 'd', 'new', 'a', 'c']);
    expect(given.map((r) => r.label)).toEqual(['a', 'b', 'c', 'd', 'new']);
  });
});

describe('jobReportDisplay (P2-D6)', () => {
  it('waits while loading', () => {
    expect(jobReportDisplay({ phase: 'loading' }, ORG)).toEqual({ kind: 'loading' });
  });

  it('shows a server refusal as not available, with nothing else', () => {
    expect(
      jobReportDisplay(
        { phase: 'error', state: 'forbidden', failure: { correlationId: 'c-1' } },
        ORG,
      ),
    ).toEqual({ kind: 'refused' });
  });

  it('shows any other failure (an outage, the 500 of the technician-row bound) as failed, with its reference', () => {
    expect(
      jobReportDisplay(
        { phase: 'error', state: 'unexpected', failure: { correlationId: 'c-2' } },
        ORG,
      ),
    ).toEqual({ kind: 'failed', state: 'unexpected', reference: 'c-2' });
    expect(jobReportDisplay({ phase: 'error', state: 'unavailable', failure: {} }, ORG)).toEqual({
      kind: 'failed',
      state: 'unavailable',
    });
  });

  it('shows an out-of-contract answer as unreadable, and a good one as the report', () => {
    expect(jobReportDisplay({ phase: 'success', data: { contractor_id: ORG } }, ORG)).toEqual({
      kind: 'unreadable',
    });
    const shown = jobReportDisplay({ phase: 'success', data: body() }, ORG);
    expect(shown.kind).toBe('report');
  });
});
