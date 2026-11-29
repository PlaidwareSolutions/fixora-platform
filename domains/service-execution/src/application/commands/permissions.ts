import { type PermissionDefinition, definePermission } from '@fixora/platform-auth';

import { DOMAIN } from './runtime.js';

/**
 * The permissions of the Service Execution routes (FIX-SVC-002 plan section 6). The rows equal to
 * these are seeded by Customer & Identity's migration `0056` (ADR-0012 R11); a route authorises one
 * of them, never a role name (R16). Technician keys are organization-typed (the assignee's
 * contractor, R9) and the command re-checks the assignee; homeowner keys are property-typed and the
 * decision command narrows to the request's creator (OD-W5-05); staff keys are platform-typed and
 * held by `platform_admin` for the audited script (OD-W5-02).
 */
export interface ServicePermission {
  readonly permission: PermissionDefinition;
  readonly resourceType: 'property' | 'organization' | null;
}

function declare(input: {
  readonly key: string;
  readonly description: string;
  readonly resourceType?: 'property' | 'organization';
}): ServicePermission {
  return Object.freeze({
    permission: definePermission({ key: input.key, owner: DOMAIN, description: input.description }),
    resourceType: input.resourceType ?? null,
  });
}

export const TECHNICIAN_WORK_ORDER_READ = declare({
  key: 'technician.work-order.read',
  description: 'Read the work orders the caller is assigned to (technician).',
  resourceType: 'organization',
});
export const TECHNICIAN_WORK_ORDER_PROGRESS = declare({
  key: 'technician.work-order.progress',
  description: 'Accept, start and complete a work order the caller is assigned to (technician).',
  resourceType: 'organization',
});
export const TECHNICIAN_WORK_ORDER_RECORD = declare({
  key: 'technician.work-order.record',
  description:
    'Record findings, tasks, parts and evidence on a work order the caller is assigned to (technician).',
  resourceType: 'organization',
});
export const TECHNICIAN_WORK_ORDER_SCOPE = declare({
  key: 'technician.work-order.scope',
  description: 'Confirm the scope of, or request a scope change on, an assigned work order.',
  resourceType: 'organization',
});
export const WORK_ORDER_READ = declare({
  key: 'work-order.read',
  description: 'Read the work orders of a service request of a property the caller may view.',
  resourceType: 'property',
});
export const SCOPE_CHANGE_DECIDE = declare({
  key: 'scope-change.decide',
  description:
    'Approve or reject a scope change on a request the caller made (the creator only, OD-W5-05).',
  resourceType: 'property',
});
/**
 * FIX-HO-014 Part 2 (G-HO-014-2 option A; OD-W7-07 option A, OD-W5-05): the homeowner's own
 * sign-off. Seeded by Customer & Identity's migration `0096`, held by the household owner role only;
 * the command narrows it to the request's creator.
 */
export const WORK_ORDER_SIGNOFF = declare({
  key: 'work-order.signoff',
  description:
    'Sign off completed work on a request the caller made (the creator only, OD-W5-05; OD-W7-07).',
  resourceType: 'property',
});
/**
 * FIX-HO-014 Part 3 (G-HO-014-1 option A; OD-W7-07 option A, OD-W5-05): the homeowner's "report a
 * problem" after completed work. Seeded by Customer & Identity's migration `0097` (its own, plan
 * H-7), held by the household owner role only; the command narrows it to the request's creator.
 */
export const WORK_ORDER_CONCERN_RECORD = declare({
  key: 'work-order.concern.record',
  description:
    'Record a problem with completed work on a request the caller made (the creator only, OD-W5-05; OD-W7-07).',
  resourceType: 'property',
});
export const WORK_ORDER_CREATE = declare({
  key: 'work-order.create',
  description: 'Create the work order of a live assignment (staff; the audited script, OD-W5-02).',
});
export const WORK_ORDER_HOMEOWNER_INSTRUCTION = declare({
  key: 'work-order.homeowner-instruction',
  description:
    "Record the homeowner's sign-off at the homeowner's explicit instruction (staff, OD-W5-09).",
});
export const WORK_ORDER_REJECTION_PATH_CONFIRM = declare({
  key: 'work-order.rejection-path.confirm',
  description:
    'Confirm the path a technician recorded after a rejected scope change (staff; OD-W5-06).',
});
/** OD-SVC-003-02 (founder round 21): seeded by Customer & Identity's migration `0077`. */
export const WORK_ORDER_ENDED_ASSIGNMENT_CLOSE = declare({
  key: 'work-order.ended-assignment.close',
  description:
    'Close a work order stranded after its assignment ended during the visit, with a governed reason (staff; OD-SVC-003-02).',
});
export const WORK_ORDER_STAFF_READ = declare({
  key: 'work-order.staff-read',
  description: 'Read any work order and list the work orders of a service request (staff).',
});

export const SERVICE_PERMISSIONS: readonly ServicePermission[] = Object.freeze([
  TECHNICIAN_WORK_ORDER_READ,
  TECHNICIAN_WORK_ORDER_PROGRESS,
  TECHNICIAN_WORK_ORDER_RECORD,
  TECHNICIAN_WORK_ORDER_SCOPE,
  WORK_ORDER_READ,
  SCOPE_CHANGE_DECIDE,
  WORK_ORDER_SIGNOFF,
  WORK_ORDER_CONCERN_RECORD,
  WORK_ORDER_CREATE,
  WORK_ORDER_HOMEOWNER_INSTRUCTION,
  WORK_ORDER_REJECTION_PATH_CONFIRM,
  WORK_ORDER_STAFF_READ,
  WORK_ORDER_ENDED_ASSIGNMENT_CLOSE,
]);
