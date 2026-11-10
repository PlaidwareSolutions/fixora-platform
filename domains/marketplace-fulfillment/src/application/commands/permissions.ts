import { type PermissionDefinition, definePermission } from '@fixora/platform-auth';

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
  readonly resourceType: 'property' | null;
}

function declare(input: {
  readonly key: string;
  readonly description: string;
  readonly resourceType?: 'property';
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

export const FULFILLMENT_PERMISSIONS: readonly FulfillmentPermission[] = Object.freeze([
  SERVICE_REQUEST_CREATE,
  SERVICE_REQUEST_READ,
  SERVICE_REQUEST_CANCEL,
  DISPATCH_MATCH,
  DISPATCH_ESCALATE,
  DISPATCH_EXCEPTION_READ,
]);
