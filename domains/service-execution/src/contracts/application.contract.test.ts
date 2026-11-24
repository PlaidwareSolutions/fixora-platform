import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import * as application from './application.js';

/**
 * FIX-SVC-002: the composition-root entry (`./application`). The commands are the fifteen of
 * specification section 7 (`AttachCompletionEvidence` in its two storage steps), the queries the
 * seven of section 8 and the two A-3 lists; every error code is stable and unique; the sink is the
 * pending one until FIX-SVC-004 (D-20).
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

const app = application.composeServiceApplication({
  logger: {
    child: () => ({}) as never,
  } as never,
});

describe('FIX-SVC-002 application entry', () => {
  test('every section 7 command, as amended, exists, plus the upload request step of AttachCompletionEvidence', () => {
    const commands = Object.keys(app.commands).sort();
    expect(amended(7)).toEqual(['RecordRejectionPathChoice', 'ConfirmRejectionPath']);
    const expected = [
      ...table(7).map(lower),
      ...amended(7).map(lower),
      'requestCompletionEvidenceUpload',
    ].sort();
    expect(commands).toEqual(expected);
    expect(commands).toHaveLength(18);
  });

  test('every section 8 query exists, plus the two A-3 list queries', () => {
    expect(Object.keys(app.queries).sort()).toEqual(
      [
        ...table(8).map(lower),
        'listMyWorkOrders',
        'listWorkOrdersForServiceRequest',
        'getRejectionPath',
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
    expect(application.SERVICE_APPLICATION_ERRORS).toHaveLength(12);
  });

  test('the ten permission keys, their resource types and their owner', () => {
    expect(
      application.SERVICE_PERMISSIONS.map((p) => [p.permission.key, p.resourceType]).sort(),
    ).toEqual(
      [
        ['scope-change.decide', 'property'],
        ['technician.work-order.progress', 'organization'],
        ['technician.work-order.read', 'organization'],
        ['technician.work-order.record', 'organization'],
        ['technician.work-order.scope', 'organization'],
        ['work-order.create', null],
        ['work-order.homeowner-instruction', null],
        ['work-order.read', 'property'],
        ['work-order.rejection-path.confirm', null],
        ['work-order.staff-read', null],
      ].sort(),
    );
    for (const p of application.SERVICE_PERMISSIONS) {
      expect(p.permission.owner).toBe('service-execution');
    }
  });

  test('the default sink is the pending one: no event before FIX-SVC-004 (D-20)', () => {
    expect(app.transitionSink).toBe(application.PENDING_TRANSITION_SINK);
    expect(app.transitionSink.kind).toBe('PENDING');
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
