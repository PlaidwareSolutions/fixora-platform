import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import * as application from './application.js';

/**
 * FIX-SVC-002: the composition-root entry (`./application`). The commands are the fifteen of
 * specification section 7 (`AttachCompletionEvidence` in its two storage steps), the queries the
 * seven of section 8 and the two A-3 lists; every error code is stable and unique; since FIX-SVC-004
 * (D-4) the sink is the outbox writer and an outbox is required.
 */
const PATH = fileURLToPath(
  new URL('../../../../docs/04-domains/06-service-execution.md', import.meta.url),
);
const spec = readFileSync(PATH, 'utf8');
const table = (number: number): string[] => {
  const start = spec.search(new RegExp(`^# ${String(number)}\\. `, 'm'));
  const rest = spec.slice(start + 1);
  const section = rest.slice(0, rest.search(/^# \d+\. /m));
  return [...section.matchAll(/^\| `([^`]+)`/gm)].map((m) => m[1] ?? '');
};
/** The names a dated amendment adds to a section (the workspace validator's FIX-ID-002 D17 rule). */
const amended = (number: number): string[] =>
  spec
    .split(/^(?=# )/m)
    .filter((part) => /^# Amendment \d{4}-\d{2}-\d{2}: /.test(part))
    .flatMap((part) => [
      ...part.matchAll(
        new RegExp(`^- \\*\\*Section ${String(number)}, [^*]+\\*\\*[^\`\\n]*\`([^\`]+)\``, 'gm'),
      ),
    ])
    .map((m) => m[1] ?? '');
const lower = (name: string): string => `${name.charAt(0).toLowerCase()}${name.slice(1)}`;

const LOGGER = { child: () => ({}) as never } as never;
/** A stand-in outbox: the composition only checks that it can append. */
const OUTBOX = { append: () => Promise.resolve() } as never;
const app = application.composeServiceApplication({ logger: LOGGER, outbox: OUTBOX });

describe('FIX-SVC-002 application entry', () => {
  test('every section 7 command, as amended, exists, plus the upload request step of AttachCompletionEvidence', () => {
    const commands = Object.keys(app.commands).sort();
    // OD-SVC-003-02: + CloseWorkOrderAfterAssignmentEnded (the amendment of 2026-11-27)
    expect(amended(7)).toEqual([
      'RecordRejectionPathChoice',
      'ConfirmRejectionPath',
      'CloseWorkOrderAfterAssignmentEnded',
      // FIX-HO-014 Part 3: the amendment of 2026-11-29 (the homeowner's "report a problem")
      'RecordCustomerConcern',
    ]);
    const expected = [
      ...table(7).map(lower),
      ...amended(7).map(lower),
      'requestCompletionEvidenceUpload',
      // FIX-HO-014 Part 2: the homeowner's own path of RecordCustomerSignoff (the amendment of
      // 2026-11-29 adds no section 7 command)
      'recordCustomerSignoffAsHomeowner',
    ].sort();
    expect(commands).toEqual(expected);
    // FIX-HO-014 Part 3: + recordCustomerConcern (20 -> 21)
    expect(commands).toHaveLength(21);
  });

  test('every section 8 query exists, plus the two A-3 list queries, the rejection path and the pending list', () => {
    expect(Object.keys(app.queries).sort()).toEqual(
      [
        ...table(8).map(lower),
        'listMyWorkOrders',
        'listWorkOrdersForServiceRequest',
        // the same A-3 list for the homeowner, with `work_start` (amendment of 2027-01-01)
        'listWorkOrdersForHomeowner',
        'getRejectionPath',
        // FIX-SVC-005 F-4 (OD-W5-06 option A: a pending change surfaces to a person)
        'listPendingScopeChanges',
        // FIX-TECH-011 D-3: the section 8 amendment of 2026-11-25 (GetInstalledParts)
        'getInstalledParts',
        // FIX-TECH-022 D-3: the section 8 amendment of 2026-12-02 (GetWorkTasks)
        'getWorkTasks',
        // G-TECH-009-1: the section 8 amendment of 2026-11-25 (ListUnconfirmedRejectionPaths)
        'listUnconfirmedRejectionPaths',
        // OD-SVC-003-02: the section 8 amendment of 2026-11-27 (ListWorkOrdersWithEndedAssignment)
        'listWorkOrdersWithEndedAssignment',
        // FIX-SVC-007: the section 8 amendment of 2026-11-28 (the two staff lists)
        'listNeedsPersonRecords',
        'listRefusedCompletions',
        // FIX-HO-014 Part 3: the section 8 amendment of 2026-11-29 (ListOpenCustomerConcerns)
        'listOpenCustomerConcerns',
      ].sort(),
    );
  });

  test('the error codes are unique across the three lists and owned by the three requirements', () => {
    const all = [
      ...application.SERVICE_ERRORS,
      ...application.SERVICE_RULE_ERRORS,
      ...application.SERVICE_APPLICATION_ERRORS,
    ];
    const codes = all.map((e) => e.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const e of all) expect(e.code.startsWith('SERVICE_')).toBe(true);
    expect([...new Set(all.map((e) => e.owner))].sort()).toEqual([
      'FIX-SVC-001',
      'FIX-SVC-002',
      'FIX-SVC-003',
    ]);
    // OD-SVC-003-02: + SERVICE_CLOSE_REASONS_UNCONFIGURED (12 -> 13)
    // FIX-HO-014 Part 2: + SERVICE_SIGNOFF_STATEMENT_NOT_APPROVED (13 -> 14)
    // G-SVC-006-1: + SERVICE_MINIMUM_PRICE_NOT_USABLE, SERVICE_PRICE_BELOW_MINIMUM (14 -> 16)
    expect(application.SERVICE_APPLICATION_ERRORS).toHaveLength(16);
  });

  test('the thirteen permission keys, their resource types and their owner', () => {
    expect(
      application.SERVICE_PERMISSIONS.map((p) => [p.permission.key, p.resourceType]).sort(),
    ).toEqual(
      [
        ['scope-change.decide', 'property'],
        ['technician.work-order.progress', 'organization'],
        ['technician.work-order.read', 'organization'],
        ['technician.work-order.record', 'organization'],
        ['technician.work-order.scope', 'organization'],
        // FIX-HO-014 Part 3 (migration 0097)
        ['work-order.concern.record', 'property'],
        ['work-order.create', null],
        // OD-SVC-003-02 (migration 0077)
        ['work-order.ended-assignment.close', null],
        ['work-order.homeowner-instruction', null],
        ['work-order.read', 'property'],
        ['work-order.rejection-path.confirm', null],
        // FIX-HO-014 Part 2 (migration 0096)
        ['work-order.signoff', 'property'],
        ['work-order.staff-read', null],
      ].sort(),
    );
    for (const p of application.SERVICE_PERMISSIONS) {
      expect(p.permission.owner).toBe('service-execution');
    }
  });

  test('FIX-SVC-004 D-4: the sink is the outbox writer, and a composition without an outbox is refused', () => {
    expect(app.transitionSink.kind).toBe('OUTBOX');
    expect(app.transitionSink).not.toBe(application.PENDING_TRANSITION_SINK);
    expect(() => application.composeServiceApplication({ logger: LOGGER })).toThrow(
      /outbox is required \(FIX-SVC-004 D-4\)/,
    );
    expect(() =>
      application.composeServiceApplication({ logger: LOGGER, outbox: {} as never }),
    ).toThrow(/outbox is required/);
    // a test may still pass its own sink (the pending one, or a recording one)
    expect(
      application.composeServiceApplication({
        logger: LOGGER,
        transitions: application.PENDING_TRANSITION_SINK,
      }).transitionSink.kind,
    ).toBe('PENDING');
    expect(() => application.createServiceWorker({ logger: LOGGER })).toThrow(
      /createServiceWorker: outbox is required/,
    );
  });

  test('FIX-SVC-004 D-7, D-8 and G-SVC-DEL-1: the worker side is exactly the five consumers, under their registry keys', () => {
    const worker = application.createServiceWorker({ logger: LOGGER, outbox: OUTBOX });
    expect(worker.consumers.map((c) => [c.name, c.eventType, c.versions])).toEqual([
      [
        'service-execution.technician-assigned',
        'fixora.marketplace_fulfillment.technician_assigned',
        [1],
      ],
      [
        'service-execution.technician-arrived',
        'fixora.marketplace_fulfillment.technician_arrived',
        [1],
      ],
      [
        'service-execution.erasure-held-report',
        'fixora.customer_identity.account_erasure_requested',
        [1],
      ],
      // G-FUL-002-1 step 3
      ['service-execution.work-started', 'fixora.service_execution.work_started', [1]],
      [
        'service-execution.visit-cancelled',
        'fixora.marketplace_fulfillment.appointment_cancelled',
        [1],
      ],
    ]);
    expect(application.SERVICE_CONSUMER_NAMES).toEqual(worker.consumers.map((c) => c.name));
  });

  test('the production outcome-code source answers null until the founder supplies the list', async () => {
    await expect(application.UNCONFIGURED.current()).resolves.toBeNull();
  });

  test("review M4: the completion evidence policy is declared with its name, owner, parameters and reasons; values are a version's, never code", () => {
    const policy = application.completionEvidencePolicy;
    expect(policy.name).toBe(application.COMPLETION_EVIDENCE_POLICY_NAME);
    expect(policy.name).toBe('service.completion-evidence');
    expect(policy.owner).toBe('service-execution');
    expect(Object.keys(policy.parameters).sort()).toEqual([
      'minimumAfterCount',
      'minimumBeforeCount',
      'minimumCompletionCount',
      'minimumScopeChangeCount',
    ]);
    const counts = { before_count: 1, after_count: 0, scope_change_count: 0, completion_count: 0 };
    const values = {
      minimumBeforeCount: 1,
      minimumAfterCount: 1,
      minimumScopeChangeCount: 0,
      minimumCompletionCount: 0,
    };
    const context = { work_order_id: '00000000-0000-4000-8000-000000000001', ...counts };
    expect(policy.evaluate(context, values)).toEqual({
      outcome: 'deny',
      reasons: ['AFTER_EVIDENCE_SHORT'],
    });
    expect(policy.evaluate({ ...context, after_count: 2 }, values)).toEqual({
      outcome: 'allow',
      reasons: ['CONDITIONS_MET'],
    });
    expect(
      policy.evaluate(context, { ...values, minimumBeforeCount: 0, minimumAfterCount: 0 }),
    ).toEqual({ outcome: 'deny', reasons: ['CONDITIONS_EMPTY'] });
    expect(policy.evaluate(context, { ...values, minimumAfterCount: -1 })).toEqual({
      outcome: 'deny',
      reasons: ['VALUES_INVALID'],
    });
    expect(application.completionEvidenceContextSchema.additionalProperties).toBe(false);
  });
});
