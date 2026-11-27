import { WORK_ORDER_STATES } from '@fixora/domain-service-execution';
import { ASSIGNMENT_END_REASONS } from '@fixora/domain-marketplace-fulfillment/application';
import { describe, expect, test } from 'vitest';

import {
  ASSIGNMENT_END_REASON_KEYS,
  type ContractorJobReportSources,
  composeContractorJobReport,
} from './contractor-job-report.js';

/** FIX-CON-009 plan D-1 to D-3, D-7: the composition of the three owner reads. */

const COMPANY = '11111111-1111-4111-8111-111111111111';
const ROW = '22222222-2222-4222-8222-222222222222';
const ROWS = [ROW];
const AT = new Date('2026-11-27T10:00:00.000Z');
const states = (over: Record<string, number> = {}) => ({
  ...Object.fromEntries(WORK_ORDER_STATES.map((s) => [s, 0])),
  ...over,
});
const reasons = (over: Record<string, number> = {}) => ({
  REQUEST_CANCELLED: 0,
  STAFF_TAKEOVER: 0,
  WORK_COMPLETED: 0,
  UNRECORDED: 0,
  ...over,
});

function sources(over: Partial<ContractorJobReportSources> = {}): {
  sources: ContractorJobReportSources;
  asked: string[];
} {
  const asked: string[] = [];
  return {
    asked,
    sources: {
      technicianIdsOfContractor: (id) => {
        asked.push(`supply:${id}`);
        return Promise.resolve(ROWS);
      },
      assignmentCountsOfTechnicians: (ids) => {
        asked.push(`fulfillment:${ids.join(',')}`);
        return Promise.resolve({ live: 3, ended: reasons({ WORK_COMPLETED: 4 }) });
      },
      countWorkOrdersOfTechnicians: (ids) => {
        asked.push(`service:${ids.join(',')}`);
        return Promise.resolve(states({ CLOSED: 4 }) as never);
      },
      clock: () => AT,
      ...over,
    },
  };
}

describe('FIX-CON-009: composeContractorJobReport', () => {
  test("the end-reason keys are Fulfillment's own closed list", () => {
    expect([...ASSIGNMENT_END_REASON_KEYS]).toEqual([...ASSIGNMENT_END_REASONS]);
  });

  test("Supply names the rows first; both counts are asked over exactly Supply's rows", async () => {
    const { sources: s, asked } = sources();
    expect(await composeContractorJobReport(s)(COMPANY)).toEqual({
      contractor_id: COMPANY,
      as_of: AT.toISOString(),
      assignments: { live: 3, ended_by_reason: reasons({ WORK_COMPLETED: 4 }) },
      work_orders: { by_state: states({ CLOSED: 4 }) },
    });
    expect(asked[0]).toBe(`supply:${COMPANY}`);
    expect(asked.slice(1).sort()).toEqual([`fulfillment:${ROW}`, `service:${ROW}`]);
  });

  test('any owner rejecting rejects the whole report (no partial report)', async () => {
    for (const failing of [
      'technicianIdsOfContractor',
      'assignmentCountsOfTechnicians',
      'countWorkOrdersOfTechnicians',
    ] as const) {
      const { sources: s } = sources({ [failing]: () => Promise.reject(new Error(failing)) });
      await expect(composeContractorJobReport(s)(COMPANY)).rejects.toThrow(failing);
    }
  });

  test('review m3: an owner refusing an over-long row list fails the report, never zeros', async () => {
    const { sources: s } = sources({
      technicianIdsOfContractor: () => Promise.resolve(Array.from({ length: 1001 }, () => ROW)),
      countWorkOrdersOfTechnicians: (ids) =>
        ids.length > 1000
          ? Promise.reject(new TypeError('technicianIds must be at most 1000'))
          : Promise.resolve(states() as never),
    });
    await expect(composeContractorJobReport(s)(COMPANY)).rejects.toThrow(TypeError);
  });

  test('an owner answering out of contract is refused, never passed on', async () => {
    const cases: Partial<ContractorJobReportSources>[] = [
      { countWorkOrdersOfTechnicians: () => Promise.resolve({ ...states(), BOGUS: 1 } as never) },
      {
        countWorkOrdersOfTechnicians: () =>
          Promise.resolve(
            Object.fromEntries(WORK_ORDER_STATES.slice(1).map((k) => [k, 0])) as never,
          ),
      },
      {
        assignmentCountsOfTechnicians: () =>
          Promise.resolve({ live: 1, ended: { ...reasons(), EXTRA: 2 } }),
      },
      { assignmentCountsOfTechnicians: () => Promise.resolve({ live: -1, ended: reasons() }) },
      {
        assignmentCountsOfTechnicians: () =>
          Promise.resolve({ live: 1, ended: reasons({ WORK_COMPLETED: 1.5 }) }),
      },
    ];
    for (const over of cases) {
      await expect(composeContractorJobReport(sources(over).sources)(COMPANY)).rejects.toThrow(
        TypeError,
      );
    }
  });
});
