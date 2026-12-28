import type { CurrentUserContextResponse } from '@fixora/api-client';

import { ROUTES } from './routes';

/**
 * Where the server's account context sends the person (FIX-HO-001 D9, D13). Every input is server
 * data; nothing here decides a business rule. The terms step is the interim rule of D13 (shown while
 * the person belongs to no household) until HO1-F1 puts the terms state on `GET /me`.
 */
export function nextRoute(context: CurrentUserContextResponse): string | undefined {
  if (!context.registered) return ROUTES.onboardingTerms;
  if (context.account_status === 'SUSPENDED' || context.account_status === 'CLOSED')
    return ROUTES.accountRestricted;
  if (context.account_status === 'PENDING_VERIFICATION') return ROUTES.accountPending;
  if ((context.households ?? []).length === 0) return ROUTES.onboardingTerms;
  return undefined;
}

/** What the terms page says while no terms exist; a change of it needs the next `version` below. */
export const TERMS_DRAFT =
  'The final terms of service are being prepared. What you accept here is a draft, not the final agreement.';

/** The placeholder terms (OD-ID-001-01 open): the version token can never be mistaken for a release. */
export const TERMS_PLACEHOLDER = Object.freeze({
  document_type: 'terms_of_service',
  version: 'placeholder-1-not-for-release',
});
