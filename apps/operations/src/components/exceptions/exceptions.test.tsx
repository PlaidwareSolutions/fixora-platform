import { describe, expect, it } from 'vitest';

import { ShellContext, type ShellState } from '../../lib/shell-context';
import { CONFIGURED, render, scriptedProvider, testServices } from '../../lib/test-services';
import { ServiceExceptionsOnly } from '../require-permission';
import {
  EndedAssignmentTable,
  ExceptionLists,
  JobFailureTable,
  NeedsPersonTable,
  RefusedCompletionTable,
  RejectionPathTable,
} from './exception-lists';

/**
 * The service-exception lists (FIX-OPSW-011 Part 2, D-9 to D-12), rendered to static markup: each list
 * only with its own key, the server's closed values in plain words (a later value shown as sent),
 * nothing decided by the screen, and no control that changes anything.
 */
const ME = '11111111-1111-4111-8111-111111111111';
const WO = '00000501-0000-4000-8000-000000000000';
const SR = '00000301-0000-4000-8000-000000000000';
const REC = '00000901-0000-4000-8000-000000000000';
const CASE = '00000801-0000-4000-8000-000000000000';
const AT = '2026-12-01T10:00:00.000Z';

function markupOf(tree: React.ReactNode, shell: ShellState) {
  const { services } = testServices(scriptedProvider(), CONFIGURED);
  return render(
    services,
    <ShellContext.Provider value={{ userId: ME, ...shell }}>{tree}</ShellContext.Provider>,
  );
}

const lists = (markup: string): string[] =>
  [...markup.matchAll(/data-list="([a-z-]+)"/g)].map((m) => m[1] ?? '');
const buttons = (markup: string): string[] =>
  [...markup.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1] ?? '');

describe('the page (D-9)', () => {
  it('mounts only for a holder of either key', () => {
    const page = <ServiceExceptionsOnly>inside</ServiceExceptionsOnly>;
    expect(markupOf(page, { permissions: ['diagnostic.review.read'] })).not.toContain('inside');
    expect(markupOf(page, { permissions: ['work-order.read'] })).not.toContain('inside');
    expect(markupOf(page, { permissions: ['work-order.staff-read'] })).toContain('inside');
    expect(markupOf(page, { permissions: ['job-failure.read'] })).toContain('inside');
  });

  it('reads each list only with its own key', () => {
    expect(lists(markupOf(<ExceptionLists />, { permissions: ['work-order.staff-read'] }))).toEqual(
      ['needs-person', 'refused-completions', 'rejection-paths', 'ended-assignments'],
    );
    expect(lists(markupOf(<ExceptionLists />, { permissions: ['job-failure.read'] }))).toEqual([
      'job-failures',
    ]);
  });

  it('says which failed jobs are unconfirmed reports from people\u2019s browsers (G-PROD-006-4)', () => {
    const markup = markupOf(<ExceptionLists />, { permissions: ['job-failure.read'] });
    expect(markup).toContain('A row that starts with “browser-sign-in” is different');
    expect(markup).toContain('nobody has confirmed it. Try to sign in to that app yourself.');
  });

  it('offers no control at the top but Refresh (the lists\u2019 controls are paging only, proved in the browser)', () => {
    const markup = markupOf(<ExceptionLists />, {
      permissions: ['work-order.staff-read', 'job-failure.read', 'ops-case.read'],
    });
    expect(buttons(markup)).toEqual(['Refresh']);
  });
});

describe('the tables (D-11)', () => {
  it('needs-person records: the kind in words, the code as sent, no work order is "None"', () => {
    const markup = markupOf(
      <NeedsPersonTable
        data={{
          records: [
            {
              record_id: REC,
              kind: 'CREATION_NEEDS_PERSON',
              error_code: 'SERVICE_OPEN_WORK_ORDER_EXISTS',
              service_request_id: SR,
              work_order_id: null,
              work_order_state: null,
              source_event_id: REC,
              recorded_at: AT,
            },
          ],
          next_after: null,
        }}
      />,
      {},
    );
    expect(markup).toContain('The work order could not be created');
    expect(markup).toContain('SERVICE_OPEN_WORK_ORDER_EXISTS');
    expect(markup).toContain('Dec 1, 2026, 4:00 AM CST');
    expect(markup).toContain('>None<');
  });

  it('needs-person records: why in the contract\u2019s own meaning, a later code word by word', () => {
    const why = (error_code: string): string =>
      markupOf(
        <NeedsPersonTable
          data={{
            records: [
              {
                record_id: REC,
                kind: 'VISIT_NOT_REACHED',
                error_code,
                service_request_id: SR,
                work_order_id: WO,
                work_order_state: 'SCHEDULED',
                source_event_id: REC,
                recorded_at: AT,
              },
            ],
            next_after: null,
          }}
        />,
        {},
      );
    // the technician did arrive: "Visit not reached" would say the opposite
    expect(why('VISIT_NOT_REACHED')).toContain('The visit was changed or replaced');
    expect(why('VISIT_NOT_REACHED')).not.toContain('Visit not reached');
    expect(why('SERVICE_OPEN_WORK_ORDER_EXISTS')).toContain(
      'Another work order of this request is still open',
    );
    expect(why('SERVICE_ASSIGNMENT_NOT_FOUND')).toContain('The assignment could not be found');
    expect(why('A_LATER_CODE')).toContain('A later code');
  });

  it('refused completions: why in words; a later basis is shown as the server sent it', () => {
    const row = {
      record_id: REC,
      work_order_id: WO,
      service_request_id: SR,
      work_order_version: 4,
      work_order_state: 'IN_PROGRESS' as const,
      refusal_code: 'SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED',
      policy_decision_id: null,
      attempted_at: AT,
      recorded_at: AT,
    };
    const markup = markupOf(
      <RefusedCompletionTable
        data={{
          refused_completions: [
            { ...row, basis: 'NO_ACTIVE_VERSION' },
            {
              ...row,
              record_id: SR,
              basis: 'A_LATER_BASIS' as unknown as 'NO_ACTIVE_VERSION',
            },
          ],
          next_after: null,
        }}
      />,
      {},
    );
    expect(markup).toContain('No rule for finishing a job is in force');
    expect(markup).toContain('A_LATER_BASIS');
  });

  it('rejection paths: whether each can be confirmed, as the server decided', () => {
    const markup = markupOf(
      <RejectionPathTable
        data={{
          rejection_paths: [
            {
              work_order_id: WO,
              service_request_id: SR,
              scope_change_id: REC,
              choice: 'CANCEL',
              chosen_at: AT,
              work_order_version: 7,
              liveness: 'FROZEN_ASSIGNMENT_ENDED',
            },
          ],
          next_after: null,
        }}
      />,
      {},
    );
    expect(markup).toContain('Cancel the work order');
    expect(markup).toContain('Cannot be confirmed: the assignment ended');
  });

  it('ended assignments: no composed reason says none can be closed; a list names the codes', () => {
    const row = {
      work_order_id: WO,
      service_request_id: SR,
      work_order_version: 3,
      state: 'ARRIVED',
      state_changed_at: AT,
      rejected_at: AT,
      recorded_path: null,
      assignment_ended_at: null,
      assignment_end_reason: null,
      status: 'UNKNOWN' as const,
    };
    const none = markupOf(
      <EndedAssignmentTable data={{ work_orders: [row], reason_codes: null, next_after: null }} />,
      {},
    );
    expect(none).toContain('close-reasons-none');
    // a reason that could not be read is not one that nobody recorded
    expect(none).toContain('Not known');
    expect(none).not.toContain('Not recorded');
    expect(none).not.toContain('ended-support');
    const ended = markupOf(
      <EndedAssignmentTable
        data={{
          work_orders: [{ ...row, assignment_end_reason: 'STAFF_TAKEOVER' }],
          reason_codes: null,
          next_after: null,
        }}
      />,
      {},
    );
    expect(ended).toContain('Staff takeover');
    expect(ended).toMatch(/ended-support.*<code>STAFF_TAKEOVER<\/code>/s);
    expect(none).toContain('Not known: the assignment could not be read');
    // the server's "closable" is not said as "now" while no close reason exists
    const waiting = markupOf(
      <EndedAssignmentTable
        data={{
          work_orders: [{ ...row, status: 'CLOSABLE' }],
          reason_codes: null,
          next_after: null,
        }}
      />,
      {},
    );
    expect(waiting).toContain('Not yet: no close reason is set up');
    expect(waiting).not.toContain('Can be closed now');
    const some = markupOf(
      <EndedAssignmentTable
        data={{
          work_orders: [{ ...row, status: 'CLOSABLE' }],
          reason_codes: ['HOMEOWNER_CANCELLED_MID_VISIT'],
          next_after: null,
        }}
      />,
      {},
    );
    expect(some).not.toContain('close-reasons-none');
    expect(some).toContain('HOMEOWNER_CANCELLED_MID_VISIT');
    expect(some).toContain('Can be closed now');
  });

  it('job failures: the case is a link only with ops-case.read; withheld fields are named', () => {
    const data = {
      job_failures: [
        {
          job_failure_id: REC,
          job_type: null,
          job_id: null,
          entity_type: 'DiagnosticCase',
          entity_id: SR,
          last_error_code: 'OUTBOX_DISPATCH_FAILED',
          attempt_count: 5,
          first_failed_at: AT,
          last_failed_at: AT,
          status: 'open' as const,
          resolved_at: null,
          correlation_id: null,
          ops_case_id: CASE,
          withheld: ['job_type' as const],
        },
      ],
      next_after: null,
    };
    const linked = markupOf(<JobFailureTable data={data} casesLinked />, {});
    expect(linked).toContain(`href="/ops/cases/${CASE}"`);
    expect(linked).toContain('Withheld');
    expect(linked).toContain('job_type');
    const plain = markupOf(<JobFailureTable data={data} casesLinked={false} />, {});
    expect(plain).not.toContain('/ops/cases/');
    expect(plain).toContain(CASE.slice(0, 8));

    // every withheld field says so, in the row and in the details; "None" is only for no value
    const all = ['job_type', 'job_id', 'entity_type', 'entity_id', 'last_error_code'] as const;
    const held = markupOf(
      <JobFailureTable
        data={{
          ...data,
          job_failures: data.job_failures.map((row) => ({
            ...row,
            entity_type: null,
            entity_id: null,
            last_error_code: null,
            ops_case_id: null,
            withheld: [...all, 'correlation_id' as const, 'ops_case_id' as const],
          })),
        }}
        casesLinked
      />,
      {},
    );
    expect(held).not.toContain('None');
    // four cells of the row and seven details
    expect(held.match(/Withheld/g)).toHaveLength(4 + 7);
    const without = markupOf(
      <JobFailureTable
        data={{
          ...data,
          job_failures: data.job_failures.map((row) => ({
            ...row,
            entity_type: null,
            entity_id: null,
            withheld: [],
          })),
        }}
        casesLinked
      />,
      {},
    );
    expect(without).not.toContain('Withheld');
    expect(without).toContain('None');
  });
});
