import { type PermissionDefinition, definePermission } from '@fixora/platform-auth';

import { OPERATIONS_DOMAIN } from '../../domain/value-objects/log-context.js';

/**
 * The permissions of the Operations case and queue routes (FIX-OPS-002 plan D-6; ADR-0012 R16, R17;
 * founder round 23, OD-W8-03 B). The rows equal to these are seeded by Customer & Identity's
 * migration `identity-operations-permissions` (R11): platform keys with no resource type, held by
 * `platform_admin` and, through FIX-ID-009's `identity-ops-agent-and-staff-reads`, `ops_agent`
 * (OD-W8-03 B). A route authorises one of them, never a
 * role name (R16). Holding a key is the only authority: an assignment grants nothing (invariant 5).
 */
export interface OperationsPermission {
  readonly permission: PermissionDefinition;
  /** No key of this domain is resource-typed: each is checked on the platform. */
  readonly resourceType: null;
}

function declare(input: { readonly key: string; readonly description: string }) {
  return Object.freeze({
    permission: definePermission({
      key: input.key,
      owner: OPERATIONS_DOMAIN,
      description: input.description,
    }),
    resourceType: null,
  });
}

export const OPS_QUEUE_READ = declare({
  key: 'ops-queue.read',
  description: 'List the Operations queues and the open cases of a queue (staff; ListOpsQueues).',
});
export const OPS_CASE_READ = declare({
  key: 'ops-case.read',
  description:
    'Read an Operations case with its assignments, escalations and internal notes, its age and its manual-action history (staff; GetOpsCase, GetSLAStatus, GetManualActionHistory).',
});
export const OPS_CASE_CREATE = declare({
  key: 'ops-case.create',
  description: 'Open an Operations case about a record of another domain (staff; CreateOpsCase).',
});
export const OPS_CASE_ASSIGN = declare({
  key: 'ops-case.assign',
  description: 'Take an Operations case or assign it to a person (staff; AssignOpsCase).',
});
export const OPS_CASE_ESCALATE = declare({
  key: 'ops-case.escalate',
  description: 'Escalate an Operations case with a reason (staff; EscalateOpsCase).',
});
export const OPS_CASE_NOTE_ADD = declare({
  key: 'ops-case.note.add',
  description: 'Add an internal note to an Operations case (staff only; AddInternalNote).',
});
export const OPS_CASE_RESOLVE = declare({
  key: 'ops-case.resolve',
  description: 'Resolve an Operations case (staff; ResolveOpsCase).',
});
export const OPS_CASE_CLOSE = declare({
  key: 'ops-case.close',
  description: 'Close a resolved Operations case (staff; CloseOpsCase).',
});

// FIX-OPS-002 Part 2 (plan D-25): the manual-action keys, held by `platform_admin` (seeded by
// `identity-operations-manual-action-permissions`) and `ops_agent` (founder round 34, G-OPS-002-5
// option B; `identity-ops-agent-manual-action-permissions`). Holding one of
// these never grants the owning domain's own key: the execute route also authorises the kind's
// owning permission (D-26).
export const OPS_MANUAL_ACTION_PROPOSE = declare({
  key: 'ops-manual-action.propose',
  description:
    'Propose a manual action on an Operations case: one declared owning-domain staff command with a reason (staff; ProposeManualAction).',
});
export const OPS_MANUAL_ACTION_AUTHORIZE = declare({
  key: 'ops-manual-action.authorize',
  description:
    'Authorize a proposed manual action under its separation-of-duties rule (staff; AuthorizeManualAction).',
});
export const OPS_MANUAL_ACTION_EXECUTE = declare({
  key: 'ops-manual-action.execute',
  description:
    'Execute an authorized manual action: call its owning-domain command once (staff power action; ExecuteManualAction).',
});

export const OPERATIONS_PERMISSIONS: readonly OperationsPermission[] = Object.freeze([
  OPS_QUEUE_READ,
  OPS_CASE_READ,
  OPS_CASE_CREATE,
  OPS_CASE_ASSIGN,
  OPS_CASE_ESCALATE,
  OPS_CASE_NOTE_ADD,
  OPS_CASE_RESOLVE,
  OPS_CASE_CLOSE,
  OPS_MANUAL_ACTION_PROPOSE,
  OPS_MANUAL_ACTION_AUTHORIZE,
  OPS_MANUAL_ACTION_EXECUTE,
]);
