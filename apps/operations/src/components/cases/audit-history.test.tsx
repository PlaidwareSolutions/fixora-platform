import type { OpsCaseViewResponse, OpsManualActionHistoryResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { AUDIT_EVENT_READ_PERMISSION, OPS_CASE_READ_PERMISSION } from '../../lib/access';
import type { AuditRow } from '../../lib/cases/audit-history';
import type { CaseDeps } from '../../lib/cases/case-api';
import { render, scriptedProvider, testServices } from '../../lib/test-services';
import { AuditHistorySection, AuditRows } from './audit-history';

/**
 * The audit section (FIX-OPSW-012 D-2 to D-5; AC-1, AC-2), rendered to static markup: absent without
 * the key, one trail per case, subject and manual action, each read only on request, and rows that
 * show exactly the server's answer.
 */
const ME = '11111111-1111-4111-8111-111111111111';
const CASE_ID = '00000801-0000-4000-8000-000000000000';
const SUBJECT = '00000301-0000-4000-8000-000000000000';
const ACTION = '00000a01-0000-4000-8000-000000000000';

const view = (subjectType = 'SERVICE_REQUEST'): OpsCaseViewResponse => ({
  case: {
    id: CASE_ID,
    case_kind: 'DISPATCH',
    subject_type: subjectType,
    subject_id: SUBJECT,
    ops_queue_id: null,
    state: 'OPEN',
    state_changed_at: '2026-12-01T10:00:00.000Z',
    opened_at: '2026-12-01T09:00:00.000Z',
    version: 1,
  },
  current_assignment: null,
  assignments: [],
  escalations: [],
  notes: [],
});

const actions: OpsManualActionHistoryResponse = {
  case_id: CASE_ID,
  manual_actions: [
    {
      id: ACTION,
      recorded_input: {},
      action_kind: 'DISPATCH_ESCALATE',
      target_type: 'SERVICE_REQUEST',
      target_id: SUBJECT,
      reason_code: 'NO_MATCH',
      state: 'PROPOSED',
      proposed_by_user_id: ME,
      proposed_at: '2026-12-01T10:00:00.000Z',
      authorized_by_user_id: null,
      authorized_at: null,
      execution_started_at: null,
      outcome_code: null,
      finished_at: null,
      version: 1,
    },
  ],
};

const DEPS = {} as CaseDeps;
const services = () => testServices(scriptedProvider()).services;

const section = (permissions: readonly string[], v = view(), deps: CaseDeps | null = DEPS) =>
  render(
    services(),
    <AuditHistorySection
      deps={deps ?? undefined}
      view={v}
      actions={actions}
      permissions={permissions}
      userId={ME}
      offline={false}
      onRefusal={() => undefined}
    />,
  );

describe('AuditHistorySection', () => {
  it('is absent without audit-event.read, whatever else the person holds (AC-1)', () => {
    expect(section([OPS_CASE_READ_PERMISSION])).toBe('');
    expect(section([])).toBe('');
    expect(section([AUDIT_EVENT_READ_PERMISSION], view(), null)).toBe('');
  });

  it('offers one trail for the case, the subject and each manual action, none read yet', () => {
    const out = section([AUDIT_EVENT_READ_PERMISSION]);
    expect(out).toContain(`data-audit-trail="ops_case:${CASE_ID}"`);
    expect(out).toContain(`data-audit-trail="service_request:${SUBJECT}"`);
    expect(out).toContain(`data-audit-trail="manual_action:${ACTION}"`);
    expect(out.match(/<button/g)?.length).toBe(3);
    expect(out).not.toContain('data-testid="audit-rows"');
    expect(out).not.toMatch(/<form|<a |<input|<select/);
  });

  it('offers no subject trail for a subject type that is not an audit type token', () => {
    const out = section([AUDIT_EVENT_READ_PERMISSION], view('NOT A TYPE'));
    expect(out).toContain('data-testid="audit-no-subject-trail"');
    expect(out.match(/<button/g)?.length).toBe(2);
  });
});

describe('AuditRows (AC-2)', () => {
  const row = (over: Partial<AuditRow> = {}): AuditRow => ({
    audit_id: 'abcdef01-0000-4000-8000-000000000000',
    actor_type: 'user',
    actor_id: ME,
    action: 'operations.case.assigned',
    resource_type: 'ops_case',
    resource_id: CASE_ID,
    request_id: null,
    correlation_id: null,
    occurred_at: '2026-12-01T10:00:00.000Z',
    reason_recorded: true,
    before_recorded: false,
    after_recorded: true,
    withheld: [],
    ...over,
  });
  const html = (rows: AuditRow[]) =>
    render(services(), <AuditRows rows={rows} userId={ME} caption="caption" />);

  it('shows the action in words beside its name, the actor, what is recorded and the reference', () => {
    const out = html([row()]);
    expect(out).toContain('Case assigned <code>operations.case.assigned</code>');
    expect(out).toContain('user 11111111 (you)');
    expect(out).toContain('Recorded: a reason, the state after.');
    expect(out).toContain('abcdef01');
  });

  it('says withheld for what the server withheld', () => {
    const out = html([
      row({
        action: null,
        actor_type: null,
        actor_id: null,
        withheld: ['action', 'actor_type', 'actor_id'],
      }),
    ]);
    expect(out).toContain('<code>withheld</code>');
    expect(out).toContain('withheld (withheld)');
    expect(out).not.toContain('(you)');
  });
});
