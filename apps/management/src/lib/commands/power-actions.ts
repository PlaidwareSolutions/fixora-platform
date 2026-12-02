import type { FORWARDED_OPERATION_IDS } from '../server/forwarded-operations';

/**
 * The Management operations the server treats as staff power actions (FIX-MGMT-014 D-2; ADR-0014;
 * OD-W8-24 A): each needs a sign-in from the last 15 minutes, which the server enforces on the
 * command itself. The shared confirmation states the rule for these and no others; it never decides
 * it. `power-actions.test.ts` holds this list equal to the server's, pinned as
 * `apps/api/src/pins/power-actions.txt`, restricted to the operations this application forwards.
 */

/** A contract operation this application sends (a type only: nothing of the server module is bundled). */
export type ManagementOperation = (typeof FORWARDED_OPERATION_IDS)[number];

export const POWER_OPERATIONS: ReadonlySet<ManagementOperation> = new Set<ManagementOperation>([
  'activatePolicyVersion',
  'approvePolicyVersion',
  'approveRoleChange',
  'assignRole',
  'closeUserAccount',
  'createSkill',
  'createTrade',
  'proposeRoleChange',
  'reinstateUser',
  'retirePolicyVersion',
  'retireSkill',
  'retireTrade',
  'revealAuditEvent',
  'revealUserContactDetails',
  'revokeRole',
  'suspendUser',
]);

export const isPowerAction = (operation: ManagementOperation): boolean =>
  POWER_OPERATIONS.has(operation);
