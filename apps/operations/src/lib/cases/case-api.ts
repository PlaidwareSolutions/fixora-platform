import type {
  OpsManualActionCommandResponse,
  OpsManualActionHistoryResponse,
  OpsCaseCommandResponse,
  OpsCaseViewResponse,
  StaffUserPageResponse,
  StaffUserResponse,
} from '@fixora/api-client';

import { type DispatchDeps, keyed, readCall, submitCommand } from '../dispatch/dispatch-api';
import type { ActionResult } from '../review/use-action';
import type { KindEntry, ManualActionKind } from './manual-actions';
import { type CaseRefusal, caseRefusalOf } from './refusals';

/**
 * Every call the case workspace makes (FIX-OPSW-010 D-1, D-2), with the dispatch screens'
 * mechanics: the generated client only, the credential renewed once through the session controller,
 * and one `Idempotency-Key` per submission held in the in-memory draft store. Every command carries
 * the version the workspace read. No server prose reaches the screen, and no note text is reported.
 */

export type CaseDeps = DispatchDeps;
export type CaseResult<T> = ActionResult<T, CaseRefusal>;
export type StaffMember = StaffUserResponse;

/** The case with its assignments, escalations and notes (GetOpsCase). */
export const readCase = (
  deps: CaseDeps,
  caseId: string,
): Promise<CaseResult<OpsCaseViewResponse>> =>
  readCall(
    deps,
    (correlationId) => deps.api.call('getOpsCase', { params: { caseId }, correlationId }),
    caseRefusalOf,
  );

/**
 * The roles whose active holders the assignee picker lists (G-OPS-002-3 A, OD-W8-03 B): the seeded
 * staff roles that hold the case keys. Presentation only: the server does not check the assignee
 * (G-OPS-002-3 stays open for that), and an assignment grants nothing (invariant 5).
 */
export const PICKER_ROLE_KEYS = Object.freeze(['ops_agent', 'platform_admin'] as const);

const readStaffPage = (
  deps: CaseDeps,
  roleKey: string,
): Promise<CaseResult<StaffUserPageResponse>> =>
  readCall(
    deps,
    (correlationId) =>
      deps.api.call('listUsers', {
        query: { status: 'ACTIVE', role_key: roleKey },
        correlationId,
      }),
    caseRefusalOf,
  );

/**
 * The active staff the picker offers: the first page (50) of each role's active holders, merged by
 * user id in the server's order. A refusal of either read refuses the whole list (no partial
 * picker).
 */
export async function readStaff(deps: CaseDeps): Promise<CaseResult<readonly StaffMember[]>> {
  const pages = await Promise.all(PICKER_ROLE_KEYS.map((role) => readStaffPage(deps, role)));
  const seen = new Set<string>();
  const members: StaffMember[] = [];
  for (const page of pages) {
    if (!page.ok) return page;
    for (const user of page.data.users) {
      if (user.erased || seen.has(user.user_id)) continue;
      seen.add(user.user_id);
      members.push(user);
    }
  }
  return { ok: true, data: Object.freeze(members), replayed: false };
}

/** The draft scope of one case: every key of it starts with this. */
export const caseScope = (caseId: string): string => `case-${caseId}`;

/** AssignOpsCase: to the signed-in person (a take) or to the picked staff member. */
export function assignCase(
  deps: CaseDeps,
  caseId: string,
  assigneeUserId: string,
  version: number,
): Promise<CaseResult<OpsCaseCommandResponse>> {
  const body = { assignee_user_id: assigneeUserId, expected_version: version };
  return submitCommand(
    deps,
    `${caseScope(caseId)}:assign`,
    body,
    (intent) => deps.api.call('assignOpsCase', { params: { caseId }, body, ...keyed(intent) }),
    caseRefusalOf,
  );
}

/** EscalateOpsCase with a reason from the approved list. */
export function escalateCase(
  deps: CaseDeps,
  caseId: string,
  reasonCode: string,
  version: number,
): Promise<CaseResult<OpsCaseCommandResponse>> {
  const body = { reason_code: reasonCode, expected_version: version };
  return submitCommand(
    deps,
    `${caseScope(caseId)}:escalate`,
    body,
    (intent) => deps.api.call('escalateOpsCase', { params: { caseId }, body, ...keyed(intent) }),
    caseRefusalOf,
  );
}

/**
 * AddInternalNote: free text, staff only (OD-W8-07 A). The text is sent as typed. A note whose outcome
 * is not known is sent again as it was, so it is never added twice (`openBody`).
 */
export function addNote(
  deps: CaseDeps,
  caseId: string,
  bodyText: string,
  version: number,
): Promise<CaseResult<OpsCaseCommandResponse>> {
  const scope = `${caseScope(caseId)}:note`;
  const body = deps.drafts.openBody(scope, { body_text: bodyText, expected_version: version });
  return submitCommand(
    deps,
    scope,
    body,
    (intent) => deps.api.call('addOpsCaseNote', { params: { caseId }, body, ...keyed(intent) }),
    caseRefusalOf,
  );
}

/** ResolveOpsCase at the version read. */
export function resolveCase(
  deps: CaseDeps,
  caseId: string,
  version: number,
): Promise<CaseResult<OpsCaseCommandResponse>> {
  const body = { expected_version: version };
  return submitCommand(
    deps,
    `${caseScope(caseId)}:resolve`,
    body,
    (intent) => deps.api.call('resolveOpsCase', { params: { caseId }, body, ...keyed(intent) }),
    caseRefusalOf,
  );
}

/** CloseOpsCase at the version read. */
export function closeCase(
  deps: CaseDeps,
  caseId: string,
  version: number,
): Promise<CaseResult<OpsCaseCommandResponse>> {
  const body = { expected_version: version };
  return submitCommand(
    deps,
    `${caseScope(caseId)}:close`,
    body,
    (intent) => deps.api.call('closeOpsCase', { params: { caseId }, body, ...keyed(intent) }),
    caseRefusalOf,
  );
}

/** The case's manual actions, oldest first (GetManualActionHistory; FIX-OPSW-011 D-1). */
export const readManualActions = (
  deps: CaseDeps,
  caseId: string,
): Promise<CaseResult<OpsManualActionHistoryResponse>> =>
  readCall(
    deps,
    (correlationId) =>
      deps.api.call('getOpsCaseManualActions', { params: { caseId }, correlationId }),
    caseRefusalOf,
  );

/**
 * ProposeManualAction (D-2): one kind on the case's own subject, a reason from the owning list, at
 * the case version read. The owning command is never called by the client; the server calls it at
 * execution. A proposal whose outcome is not known is sent again as it was (`openBody`).
 */
export function proposeAction(
  deps: CaseDeps,
  caseId: string,
  proposal: {
    readonly kind: ManualActionKind;
    readonly targetType: KindEntry['targetType'];
    readonly targetId: string;
    readonly reasonCode: string;
    /** FIX-OPS-006 D-2: the kind's recorded input; sent only where the kind declares fields. */
    readonly input?: Readonly<Record<string, string | number>>;
  },
  version: number,
): Promise<CaseResult<OpsManualActionCommandResponse>> {
  const scope = `${caseScope(caseId)}:propose`;
  const body = deps.drafts.openBody(scope, {
    action_kind: proposal.kind,
    target_type: proposal.targetType,
    target_id: proposal.targetId,
    reason_code: proposal.reasonCode,
    ...(proposal.input === undefined || Object.keys(proposal.input).length === 0
      ? {}
      : { input: proposal.input }),
    expected_version: version,
  });
  return submitCommand(
    deps,
    scope,
    body,
    (intent) =>
      deps.api.call('proposeOpsManualAction', { params: { caseId }, body, ...keyed(intent) }),
    caseRefusalOf,
  );
}

/** AuthorizeManualAction (D-3) at the action's version read. */
export function authorizeAction(
  deps: CaseDeps,
  caseId: string,
  actionId: string,
  version: number,
): Promise<CaseResult<OpsManualActionCommandResponse>> {
  const body = { expected_version: version };
  return submitCommand(
    deps,
    `${caseScope(caseId)}:authorize:${actionId}`,
    body,
    (intent) =>
      deps.api.call('authorizeOpsManualAction', {
        params: { actionId },
        body,
        ...keyed(intent),
      }),
    caseRefusalOf,
  );
}

/** ExecuteManualAction (D-3, D-4): accepted as EXECUTING; the result is read from the history. */
export function executeAction(
  deps: CaseDeps,
  caseId: string,
  actionId: string,
  version: number,
): Promise<CaseResult<OpsManualActionCommandResponse>> {
  const body = { expected_version: version };
  return submitCommand(
    deps,
    `${caseScope(caseId)}:execute:${actionId}`,
    body,
    (intent) =>
      deps.api.call('executeOpsManualAction', { params: { actionId }, body, ...keyed(intent) }),
    caseRefusalOf,
  );
}
