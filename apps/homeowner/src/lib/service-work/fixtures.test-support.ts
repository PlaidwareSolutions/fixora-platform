/** Contract-shaped bodies of the homeowner's Service Execution reads (FIX-HO-011 unit tests). */
export const REQUEST = '33333333-3333-4333-8333-333333333333';
export const WO = '55555555-5555-4555-8555-555555555555';
export const OLD_WO = '66666666-6666-4666-8666-666666666666';
export const V1 = '77777777-7777-4777-8777-777777777771';
export const V2 = '77777777-7777-4777-8777-777777777772';
export const CHANGE = '88888888-8888-4888-8888-888888888888';
export const AT = '2030-03-01T15:30:00.000Z';

export const workOrder = (id: string, state: string) => ({
  id,
  service_request_id: REQUEST,
  state,
  state_changed_at: AT,
  version: 3,
});
export const version = (id: string, n: number, words: string, price: unknown = null) => ({
  id,
  work_order_id: WO,
  version_number: n,
  based_on_scope_version_id: n === 1 ? null : V1,
  work_description: words,
  created_at: AT,
  price,
});
export const PRICE = {
  total: { amount_minor: 12500, currency: 'USD' },
  lines: [{ kind: 'LABOR', amount: { amount_minor: 12500, currency: 'USD' } }],
};
export const currentScope = (
  state: string,
  current: unknown,
  pending: unknown = null,
): Record<string, unknown> => ({
  work_order_id: WO,
  work_order_state: state,
  current,
  pending_change: pending,
  work_order_version: 3,
  can_confirm_scope: false,
  can_start_work: false,
  can_request_scope_change: false,
  can_record_rejection_path: false,
  rejection_path: null,
  // FIX-TECH-021 D-4: contract-shaped; never true for a household viewer
  can_confirm_scope_with_price: false,
  can_request_scope_change_with_price: false,
});
export const history = (versions: unknown[], current: string | null) => ({
  work_order_id: WO,
  current_scope_version_id: current,
  versions,
  changes: [],
});
export const pending = {
  id: CHANGE,
  work_order_id: WO,
  base_scope_version_id: V1,
  proposed_scope_version_id: V2,
  status: 'PENDING',
  requested_at: AT,
  decided_at: null,
  version: 1,
};
/** FIX-HO-012: a contract-shaped `CustomerApprovalStatusResponse` (prices as the server serves them). */
export const approvalStatus = (
  state: string,
  options: {
    readonly pending?: boolean;
    readonly canApprove?: boolean;
    readonly canReject?: boolean;
    readonly priced?: boolean;
  } = {},
): Record<string, unknown> => ({
  work_order_id: WO,
  work_order_state: state,
  pending:
    options.pending === false
      ? null
      : {
          scope_change_id: CHANGE,
          version: 2,
          requested_at: AT,
          base_scope_version_id: V1,
          base_work_description: 'Clear the condensate line',
          proposed_scope_version_id: V2,
          proposed_work_description: 'Clear the line and replace the trap',
          base_price: options.priced === true ? PRICE : null,
          proposed_price: options.priced === true ? PRICE : null,
          price_change: options.priced === true ? { amount_minor: 0, currency: 'USD' } : null,
        },
  last_decision: null,
  can_approve_scope_change: options.canApprove ?? false,
  can_reject_scope_change: options.canReject ?? false,
});

/** FIX-HO-014: contract-shaped completed-work bodies (`TechnicianFindingsResponse` and the others). */
export const FINDING = '99999999-1111-4111-8111-111111111111';
export const FINDING_FIX = '99999999-1111-4111-8111-111111111112';
export const PART = '99999999-2222-4222-8222-222222222221';
export const OUTCOME = '99999999-3333-4333-8333-333333333331';
export const finding = (id: string, words: string, supersedes: string | null = null) => ({
  id,
  work_order_id: WO,
  source_type: 'TECHNICIAN_CONFIRMED',
  description: words,
  observed_at: AT,
  supersedes_finding_id: supersedes,
  recorded_at: AT,
});
export const findings = (rows: unknown[]) => ({
  work_order_id: WO,
  findings: rows,
  work_order_version: 3,
  can_record_finding: false,
  correctable_finding_ids: [],
  can_accept_work_order: false,
});
export const part = (id: string, words: string, supersedes: string | null = null) => ({
  id,
  work_order_id: WO,
  work_task_id: null,
  description: words,
  manufacturer: 'Acme',
  model_number: null,
  serial_number: 'SN-1',
  quantity: 2,
  installed_at: AT,
  supersedes_installed_part_id: supersedes,
});
export const parts = (rows: unknown[]) => ({
  work_order_id: WO,
  parts: rows,
  work_order_version: 3,
  can_record_part: false,
  correctable_part_ids: [],
});
export const outcome = (
  summary: string | null | undefined,
  actions: { readonly can_sign_off?: boolean; readonly can_report_problem?: boolean } = {},
) => ({
  work_order_id: WO,
  outcome:
    summary === undefined
      ? null
      : {
          id: OUTCOME,
          work_order_id: WO,
          outcome_code: 'TEST_RESOLVED',
          summary,
          recorded_at: AT,
          supersedes_outcome_id: null,
        },
  // FIX-HO-014 Part 2 and H-8: the version and the server's two statements
  work_order_version: 3,
  can_sign_off: actions.can_sign_off ?? false,
  can_report_problem: actions.can_report_problem ?? false,
});
