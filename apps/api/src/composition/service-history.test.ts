import {
  FULFILLMENT_APPLICATION_ERRORS,
  FULFILLMENT_ERRORS,
} from '@fixora/domain-marketplace-fulfillment/application';
import {
  SERVICE_APPLICATION_ERRORS,
  SERVICE_ERRORS,
  SERVICE_RULE_ERRORS,
} from '@fixora/domain-service-execution/application';
import { AppError, type ErrorDefinition, isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import type { ProjectedHistoryPage } from '../routes/service-history-types.js';
import {
  type HistoryRequestReads,
  type HistoryWorkOrderReads,
  composeServiceHistoryText,
} from './service-history.js';

/**
 * FIX-HO-015 plan D-4, D-5, D-6, D-7: the trade from Fulfillment once per request, the creator's
 * text from Service Execution's household reads (only for a kind with a current record), the owner's
 * refusal as `null` text, every other failure propagated (ADR-0011 S6), superseded records without
 * text, and nothing but the declared fields in the answer.
 */
const USER = '0b6f1f0e-2a5c-4d3e-9f8a-7c6b5a4d3e2f';
const PROPERTY = '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const REQUEST = '11111111-1111-4111-8111-111111111111';
const WO_A = '22222222-2222-4222-8222-222222222222';
const WO_B = '33333333-3333-4333-8333-333333333333';
const F_OLD = '44444444-4444-4444-8444-444444444444';
const F_NEW = '55555555-5555-4555-8555-555555555555';
const PART = '66666666-6666-4666-8666-666666666666';
const OUTCOME = '77777777-7777-4777-8777-777777777777';
const AT = '2026-11-20T10:00:00.000Z';

const byCode = new Map(
  [
    ...SERVICE_ERRORS,
    ...SERVICE_RULE_ERRORS,
    ...SERVICE_APPLICATION_ERRORS,
    ...FULFILLMENT_ERRORS,
    ...FULFILLMENT_APPLICATION_ERRORS,
  ].map((definition) => [definition.code, definition]),
);
function definition(code: string): ErrorDefinition {
  const found = byCode.get(code);
  if (found === undefined) throw new Error(`no error ${code}`);
  return found;
}
const notPermitted = definition('SERVICE_ACTOR_NOT_PERMITTED');
const portDown = definition('SERVICE_PORT_UNAVAILABLE');
const requestMissing = definition('FULFILLMENT_SERVICE_REQUEST_NOT_FOUND');

function page(): ProjectedHistoryPage {
  const entry = (workOrderId: string) => ({
    work_order_id: workOrderId,
    service_request_id: REQUEST,
    completed_at: AT,
    source_type: 'TECHNICIAN_CONFIRMED',
    findings: [] as ProjectedHistoryPage['entries'][number]['findings'],
    installed_parts: [] as ProjectedHistoryPage['entries'][number]['installed_parts'],
    outcomes: [] as ProjectedHistoryPage['entries'][number]['outcomes'],
  });
  return {
    property_id: PROPERTY,
    next_after: null,
    entries: [
      {
        ...entry(WO_A),
        findings: [
          {
            finding_id: F_OLD,
            observed_at: AT,
            source_type: 'TECHNICIAN_CONFIRMED',
            status: 'SUPERSEDED',
            superseded_by_finding_id: F_NEW,
          },
          {
            finding_id: F_NEW,
            observed_at: AT,
            source_type: 'TECHNICIAN_CONFIRMED',
            status: 'CURRENT',
            superseded_by_finding_id: null,
          },
        ],
        installed_parts: [
          {
            installed_part_id: PART,
            work_task_id: null,
            quantity: 2,
            installed_at: AT,
            source_type: 'TECHNICIAN_CONFIRMED',
            status: 'CURRENT',
            superseded_by_installed_part_id: null,
          },
        ],
        outcomes: [
          {
            service_outcome_id: OUTCOME,
            outcome_code: 'RESOLVED',
            recorded_at: AT,
            status: 'CURRENT',
            superseded_by_outcome_id: null,
          },
        ],
      },
      // a second work order of the same request, with no record: no Service Execution read at all
      entry(WO_B),
    ],
  };
}

interface World {
  calls: string[];
  requests: HistoryRequestReads;
  workOrders: HistoryWorkOrderReads;
}

function world(
  fail: {
    request?: AppError | Error;
    findings?: AppError | Error;
    outcome?: AppError | Error;
  } = {},
): World {
  const calls: string[] = [];
  const failOr = <T>(error: AppError | Error | undefined, value: T): Promise<T> =>
    error === undefined ? Promise.resolve(value) : Promise.reject(error);
  return {
    calls,
    requests: {
      getServiceRequest: (id) => {
        calls.push(`request ${id}`);
        return failOr(fail.request, { trade_code: 'PLUMBING', price: 'never read' });
      },
    },
    workOrders: {
      getTechnicianFindings: (viewer, id) => {
        calls.push(`findings ${viewer.kind} ${viewer.userId} ${id}`);
        // the owner returns only the current finding to the household (FIX-HO-014 review MINOR-1)
        return failOr(fail.findings, {
          findings: [{ id: F_NEW, description: 'Corroded valve seat' }],
        });
      },
      getInstalledParts: (viewer, id) => {
        calls.push(`parts ${viewer.kind} ${viewer.userId} ${id}`);
        return Promise.resolve({
          parts: [
            { id: PART, description: 'Shut-off valve', manufacturer: 'Make', serial_number: 'S-1' },
          ],
        });
      },
      getServiceOutcome: (viewer, id) => {
        calls.push(`outcome ${viewer.kind} ${viewer.userId} ${id}`);
        return failOr(fail.outcome, {
          outcome: { id: OUTCOME, summary: 'Leak fixed' },
          can_sign_off: true,
        });
      },
    },
  };
}

const codeOf = (error: unknown): unknown => (isAppError(error) ? error.code : error);

describe('FIX-HO-015 composeServiceHistoryText', () => {
  test('D-4, D-5: the trade once per request and the text of current records, read as the caller', async () => {
    const w = world();
    const composed = await composeServiceHistoryText(w).compose(page(), USER);
    expect(w.calls).toEqual([
      `request ${REQUEST}`,
      `findings HOMEOWNER ${USER} ${WO_A}`,
      `parts HOMEOWNER ${USER} ${WO_A}`,
      `outcome HOMEOWNER ${USER} ${WO_A}`,
    ]);
    const [first, second] = composed.entries;
    expect(first?.trade_code).toBe('PLUMBING');
    expect(second?.trade_code).toBe('PLUMBING');
    expect(first?.findings.map((finding) => [finding.finding_id, finding.description])).toEqual([
      [F_OLD, null],
      [F_NEW, 'Corroded valve seat'],
    ]);
    expect(first?.installed_parts.map((part) => part.description)).toEqual(['Shut-off valve']);
    expect(first?.outcomes.map((outcome) => outcome.summary)).toEqual(['Leak fixed']);
    expect(composed.next_after).toBeNull();
  });

  test('D-6: only the declared fields; nothing else of the owners leaks (no price, make, serial)', async () => {
    const composed = await composeServiceHistoryText(world()).compose(page(), USER);
    const entry = composed.entries[0];
    expect(Object.keys(composed).sort()).toEqual(['entries', 'next_after', 'property_id']);
    expect(Object.keys(entry ?? {}).sort()).toEqual([
      'completed_at',
      'findings',
      'installed_parts',
      'outcomes',
      'service_request_id',
      'source_type',
      'trade_code',
      'work_order_id',
    ]);
    expect(Object.keys(entry?.installed_parts[0] ?? {}).sort()).toEqual([
      'description',
      'installed_at',
      'installed_part_id',
      'quantity',
      'source_type',
      'status',
      'superseded_by_installed_part_id',
      'work_task_id',
    ]);
    expect(JSON.stringify(composed)).not.toMatch(
      /price|amount|payment|estimate|currency|serial|manufacturer|can_sign_off/i,
    );
  });

  test('D-4: an unknown request gives a null trade', async () => {
    const composed = await composeServiceHistoryText(
      world({ request: new AppError(requestMissing) }),
    ).compose(page(), USER);
    expect(composed.entries.map((entry) => entry.trade_code)).toEqual([null, null]);
  });

  test('D-5: the owner refusing this viewer leaves the text null, and is no error', async () => {
    const composed = await composeServiceHistoryText(
      world({ findings: new AppError(notPermitted), outcome: new AppError(notPermitted) }),
    ).compose(page(), USER);
    expect(composed.entries[0]?.findings.map((finding) => finding.description)).toEqual([
      null,
      null,
    ]);
    expect(composed.entries[0]?.outcomes.map((outcome) => outcome.summary)).toEqual([null]);
    expect(composed.entries[0]?.installed_parts.map((part) => part.description)).toEqual([
      'Shut-off valve',
    ]);
  });

  test('S6: a port that cannot answer, or any other failure, fails the whole read', async () => {
    const text = (fail: Parameters<typeof world>[0]) =>
      composeServiceHistoryText(world(fail))
        .compose(page(), USER)
        .catch((error: unknown) => error);
    expect(codeOf(await text({ findings: new AppError(portDown) }))).toBe(
      'SERVICE_PORT_UNAVAILABLE',
    );
    const boom = new Error('database down');
    expect(await text({ request: boom })).toBe(boom);
    expect(await text({ outcome: boom })).toBe(boom);
  });

  test('D-8: the composition declares Service Execution port failure only', () => {
    expect(composeServiceHistoryText(world()).errors.map((error) => error.code)).toEqual([
      'SERVICE_PORT_UNAVAILABLE',
    ]);
  });
});
