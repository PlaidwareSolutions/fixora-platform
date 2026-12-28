import type { ClientState } from '@fixora/api-client';

/**
 * Whether a failed read means the server does not show this to the person (any more): what an earlier
 * answer said then leaves the page. An outage, a timeout or an expired session is not a refusal.
 */
export const isReadRefusal = (state: ClientState): boolean =>
  state === 'forbidden' || state === 'not_registered' || state === 'account_restricted';
