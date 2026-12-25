/**
 * The server's keys of the onboarding legs (FIX-OPSW-007 Part 2, P2-2). Presentation only (ADR-0012
 * R19): a control is shown to a person whose server list holds its key, and every call is authorised
 * again by its route. `onboarding.test.ts` ties each key to the seed.
 */
/** Without it the company's own record is not asked for (G-OPSW-007-7). */
export const COMPANY_READ_PERMISSION = 'contractor.read';
export const COMPANY_CREATE_PERMISSION = 'contractor.create';
export const INVITATION_CREATE_PERMISSION = 'organization-invitation.create';
export const INVITATION_CANCEL_PERMISSION = 'organization-invitation.revoke';
export const BLOCK_CREATE_PERMISSION = 'risk.eligibility-block.create';
export const SKILLS_REVISE_PERMISSION = 'technician.skills.revise';
/** The staff fallback for a technician's own times (FIX-SUP-006). */
export const AVAILABILITY_OVERRIDE_PERMISSION = 'technician.availability.override';
/** The key of the trade and skill list the revision is chosen from. */
export const TRADES_READ_PERMISSION = 'trade.manage';
