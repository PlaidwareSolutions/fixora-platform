import { type PermissionDefinition, definePermission } from '@fixora/platform-auth';

import { DOMAIN } from './runtime.js';

/**
 * The permissions of the Commerce Part 1 routes (FIX-COM-002 plan D-14). The rows equal to these are
 * seeded by Customer & Identity's migration `0069` (ADR-0012 R11); a route authorises one of them,
 * never a role name (R16). Homeowner keys are property-typed (the property of the work order's
 * service request) and every command narrows them to the request's creator (OD-W6-18 option A);
 * staff keys are platform-typed and held by `platform_admin` for the audited fallback (OD-W6-08
 * option A). No technician or contractor key exists in Part 1.
 */
export interface CommercePermission {
  readonly permission: PermissionDefinition;
  readonly resourceType: 'property' | null;
}

function declare(input: {
  readonly key: string;
  readonly description: string;
  readonly resourceType?: 'property';
}): CommercePermission {
  return Object.freeze({
    permission: definePermission({ key: input.key, owner: DOMAIN, description: input.description }),
    resourceType: input.resourceType ?? null,
  });
}

export const PAYMENT_READ = declare({
  key: 'payment.read',
  description:
    'Read the payment of a work order on a property the caller may view (the payer only).',
  resourceType: 'property',
});
export const PAYMENT_CREATE = declare({
  key: 'payment.create',
  description:
    "Create the payment of a work order on the caller's request (the request's creator).",
  resourceType: 'property',
});
export const PAYMENT_AUTHORIZE = declare({
  key: 'payment.authorize',
  description:
    'Authorize, or raise the authorization of, a payment the caller pays (the payer only).',
  resourceType: 'property',
});
export const PAYMENT_CAPTURE = declare({
  key: 'payment.capture',
  description: 'Capture an authorized payment (staff; OD-W6-03 option D: a person presses charge).',
});
export const PAYMENT_REFUND = declare({
  key: 'payment.refund',
  description: 'Refund part of a captured payment (staff; OD-W6-06 placeholder).',
});
export const PAYMENT_RECONCILE = declare({
  key: 'payment.reconcile',
  description:
    "Read the provider's record of an unclear payment call, or confirm a recovered outcome (staff).",
});
export const PAYMENT_STAFF_READ = declare({
  key: 'payment.staff-read',
  description:
    'Read any payment with its fee split, provider calls and reconciliation items (staff).',
});

export const COMMERCE_PERMISSIONS: readonly CommercePermission[] = Object.freeze([
  PAYMENT_READ,
  PAYMENT_CREATE,
  PAYMENT_AUTHORIZE,
  PAYMENT_CAPTURE,
  PAYMENT_REFUND,
  PAYMENT_RECONCILE,
  PAYMENT_STAFF_READ,
]);
