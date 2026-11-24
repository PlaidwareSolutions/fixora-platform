import { type PermissionDefinition, definePermission } from '@fixora/platform-auth';

import type { VisitAction, VisitSide } from '../../domain/state-machines/visit-allowance.js';
import { DOMAIN } from './runtime.js';

/**
 * The permissions of the Part A routes (FIX-FUL-002 plan section 10). The rows that equal these are
 * seeded by Customer & Identity's migration (ADR-0012 R11); a route authorises one of them, never a
 * role name (R16). Homeowner permissions are `property`-typed (the Authorizer checks the property
 * grant); the dispatch permissions are platform-typed and held by `platform_admin` for the audited
 * script (OD-W4-01) until the Operations domain adds a dispatcher role.
 */
export interface FulfillmentPermission {
  readonly permission: PermissionDefinition;
  readonly resourceType: 'property' | 'organization' | null;
}

function declare(input: {
  readonly key: string;
  readonly description: string;
  readonly resourceType?: 'property' | 'organization';
}): FulfillmentPermission {
  return Object.freeze({
    permission: definePermission({ key: input.key, owner: DOMAIN, description: input.description }),
    resourceType: input.resourceType ?? null,
  });
}

export const SERVICE_REQUEST_CREATE = declare({
  key: 'service-request.create',
  description: 'Create a service request for a property the caller may edit.',
  resourceType: 'property',
});
export const SERVICE_REQUEST_READ = declare({
  key: 'service-request.read',
  description: 'Read a service request of a property the caller may view.',
  resourceType: 'property',
});
export const SERVICE_REQUEST_CANCEL = declare({
  key: 'service-request.cancel',
  description: 'Cancel a service request the caller made.',
  resourceType: 'property',
});
export const DISPATCH_MATCH = declare({
  key: 'dispatch.match',
  description: 'Start matching, generate candidates and offer a job on a service request (staff).',
});
export const DISPATCH_ESCALATE = declare({
  key: 'dispatch.escalate',
  description: 'Send a service request to manual dispatch (staff).',
});
export const DISPATCH_EXCEPTION_READ = declare({
  key: 'dispatch.exception.read',
  description: 'List open dispatch exceptions and read the candidates of a request (staff).',
});

export const DISPATCH_ASSIGN = declare({
  key: 'dispatch.assign',
  description: 'Assign a technician to a request in manual dispatch (staff).',
});
export const APPOINTMENT_RESCHEDULE = declare({
  key: 'appointment.reschedule',
  description: 'Reschedule an appointment of a request the caller made (homeowner side).',
  resourceType: 'property',
});
export const APPOINTMENT_CANCEL = declare({
  key: 'appointment.cancel',
  description: 'Cancel an appointment of a request the caller made (homeowner side).',
  resourceType: 'property',
});
export const JOB_OFFER_READ = declare({
  key: 'job-offer.read',
  description: "Read the caller's own job offers, area level only (technician).",
  resourceType: 'organization',
});
export const JOB_OFFER_RESPOND = declare({
  key: 'job-offer.respond',
  description: "Accept or decline the caller's own job offer (technician).",
  resourceType: 'organization',
});
export const TECHNICIAN_APPOINTMENT_READ = declare({
  key: 'technician.appointment.read',
  description: "Read the caller's own assignments and appointments (technician).",
  resourceType: 'organization',
});
export const TECHNICIAN_DIAGNOSTIC_BRIEF_READ = declare({
  key: 'technician.diagnostic-brief.read',
  description:
    'Read the preliminary diagnostic brief of a request the caller is assigned to, while the assignment is live (technician; FIX-TECH-006).',
  resourceType: 'organization',
});
export const TECHNICIAN_APPOINTMENT_SCHEDULE = declare({
  key: 'technician.appointment.schedule',
  description: 'Schedule the arrival window of an assigned request (technician).',
  resourceType: 'organization',
});
export const TECHNICIAN_APPOINTMENT_RESCHEDULE = declare({
  key: 'technician.appointment.reschedule',
  description: 'Reschedule the technician side of an appointment (technician).',
  resourceType: 'organization',
});
export const TECHNICIAN_APPOINTMENT_CANCEL = declare({
  key: 'technician.appointment.cancel',
  description: 'Cancel the technician side of an appointment (technician).',
  resourceType: 'organization',
});
export const TECHNICIAN_APPOINTMENT_PROGRESS = declare({
  key: 'technician.appointment.progress',
  description: 'Mark the technician en route or arrived (technician).',
  resourceType: 'organization',
});
export const TECHNICIAN_LOCATION_UPDATE = declare({
  key: 'technician.location.update',
  description: 'Update the technician operational location (refused until OD-W4-05 is decided).',
  resourceType: 'organization',
});

export const FULFILLMENT_PERMISSIONS: readonly FulfillmentPermission[] = Object.freeze([
  SERVICE_REQUEST_CREATE,
  SERVICE_REQUEST_READ,
  SERVICE_REQUEST_CANCEL,
  DISPATCH_MATCH,
  DISPATCH_ESCALATE,
  DISPATCH_EXCEPTION_READ,
  DISPATCH_ASSIGN,
  APPOINTMENT_RESCHEDULE,
  APPOINTMENT_CANCEL,
  JOB_OFFER_READ,
  JOB_OFFER_RESPOND,
  TECHNICIAN_APPOINTMENT_READ,
  TECHNICIAN_DIAGNOSTIC_BRIEF_READ,
  TECHNICIAN_APPOINTMENT_SCHEDULE,
  TECHNICIAN_APPOINTMENT_RESCHEDULE,
  TECHNICIAN_APPOINTMENT_CANCEL,
  TECHNICIAN_APPOINTMENT_PROGRESS,
  TECHNICIAN_LOCATION_UPDATE,
]);

/**
 * FIX-FUL-007 (plan section 2): the permission of the route that serves each visit action, per side.
 * The visit allowance lists an action only when the viewer holds this permission on the resource
 * (the route asks the authorizer), so a word is never offered that the route would refuse. The
 * route table is held to this map by `routes/fulfillment.test.ts`.
 */
export const VISIT_ACTION_PERMISSIONS: Readonly<
  Record<VisitSide, Readonly<Partial<Record<VisitAction, FulfillmentPermission>>>>
> = Object.freeze({
  HOMEOWNER: Object.freeze({ RESCHEDULE: APPOINTMENT_RESCHEDULE, CANCEL: APPOINTMENT_CANCEL }),
  TECHNICIAN: Object.freeze({
    RESCHEDULE: TECHNICIAN_APPOINTMENT_RESCHEDULE,
    CANCEL: TECHNICIAN_APPOINTMENT_CANCEL,
    MARK_EN_ROUTE: TECHNICIAN_APPOINTMENT_PROGRESS,
    MARK_ARRIVED: TECHNICIAN_APPOINTMENT_PROGRESS,
  }),
});
