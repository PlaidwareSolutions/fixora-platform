import { type PermissionDefinition, definePermission } from '@fixora/platform-auth';

import { DOMAIN } from './runtime.js';

/**
 * The permissions of the Commerce Part 1 routes (FIX-COM-002 plan D-14). The rows equal to these are
 * seeded by Customer & Identity's migration `0072` (ADR-0012 R11); a route authorises one of them,
 * never a role name (R16). Homeowner keys are held by the `homeowner` role and checked on the
 * caller's own user resource; every command narrows them to the request's creator (OD-W6-18
 * option A), so no household role carries payment authority (ADR-0012 R15);
 * staff keys are platform-typed and held by `platform_admin` for the audited fallback (OD-W6-08
 * option A). No technician or contractor key exists in Part 1; FIX-TECH-013 adds the technician's earnings read, FIX-CON-010 the company's payout report.
 */
export interface CommercePermission {
  readonly permission: PermissionDefinition;
  readonly resourceType: null;
}

function declare(input: {
  readonly key: string;
  readonly description: string;
}): CommercePermission {
  return Object.freeze({
    permission: definePermission({ key: input.key, owner: DOMAIN, description: input.description }),
    resourceType: null,
  });
}

export const PAYMENT_READ = declare({
  key: 'payment.read',
  description: 'Read a payment the caller pays (the request creator only).',
});
export const PAYMENT_CREATE = declare({
  key: 'payment.create',
  description:
    "Create the payment of a work order on the caller's request (the request's creator).",
});
export const PAYMENT_AUTHORIZE = declare({
  key: 'payment.authorize',
  description:
    'Authorize, or raise the authorization of, a payment the caller pays (the payer only).',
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

// FIX-COM-002 Part 3 (plan P3-D10; migration `0118`): staff keys held by `platform_admin`
export const PAYOUT_EVALUATE = declare({
  key: 'payout.evaluate',
  description:
    "Evaluate a payout's eligibility and hold an eligible payout for release (staff; OD-W6-07 A).",
});
export const PAYOUT_RELEASE = declare({
  key: 'payout.release',
  description: 'Release one eligible payout to the payee (staff; OD-W6-07 A: a person releases).',
});

// FIX-COM-002 Part 11 (plan P11-D5; migration `0147`): a staff key held by `platform_admin`
export const PAYEE_ONBOARD = declare({
  key: 'payee.onboard',
  description:
    "Start a contractor company's onboarding at the payment provider (staff; owner decision 2026-12-02).",
});

// FIX-TECH-013 (plan D-4; migration `0126`): organization-typed, held by the `technician` role only;
// the query narrows it to the caller's own ACTIVE technician rows in the path's company
export const TECHNICIAN_EARNINGS_READ = declare({
  key: 'technician.self.earnings.read',
  description:
    "Read the payout status of the caller's own completed jobs in a company (the technician; status only, never an amount).",
});

// FIX-CON-010 (plan D-2, D-4; migration `0126`): organization-typed, held by `contractor_admin`
// only; the company's own payouts with the amount paid out (OD-W6-20 A)
export const CONTRACTOR_PAYOUT_REPORT_READ = declare({
  key: 'contractor.payout-report.read',
  description:
    "Read the company's own payouts with their amounts and statuses (the contractor administrator; OD-W6-20 A).",
});

// FIX-CON-013 Part 2 (its identity migration): organization-typed, held by `contractor_admin` only; the staff key
// `payee.onboard` is another one, because staff act for a company they do not belong to
export const PAYEE_ONBOARD_OWN = declare({
  key: 'payee.onboard-own',
  description:
    "Start the company's own setup at the payment provider, or get a new address for it (the contractor administrator; owner decision 2026-12-24).",
});

export const COMMERCE_PERMISSIONS: readonly CommercePermission[] = Object.freeze([
  PAYMENT_READ,
  PAYMENT_CREATE,
  PAYMENT_AUTHORIZE,
  PAYMENT_CAPTURE,
  PAYMENT_REFUND,
  PAYMENT_RECONCILE,
  PAYMENT_STAFF_READ,
  PAYOUT_EVALUATE,
  PAYOUT_RELEASE,
  PAYEE_ONBOARD,
  TECHNICIAN_EARNINGS_READ,
  CONTRACTOR_PAYOUT_REPORT_READ,
  PAYEE_ONBOARD_OWN,
]);
