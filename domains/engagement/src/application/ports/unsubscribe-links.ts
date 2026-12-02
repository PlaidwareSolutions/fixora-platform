import type { UnsubscribeKeyring } from '../../domain/value-objects/unsubscribe-token.js';

/**
 * What a composition passes in for the marketing unsubscribe link (FIX-ENG-007 plan D-10). The
 * keyring verifies (`fixora-api`) and signs (`fixora-worker`); it comes from the sealed runtime
 * secret `ENGAGEMENT_UNSUBSCRIBE_SIGNING_KEYS` and is never logged. Absent, no link verifies (every
 * unsubscribe request is refused alike) and none is issued.
 *
 * `lifetimeSeconds` (`ENGAGEMENT_UNSUBSCRIBE_LINK_LIFETIME`) has NO default: it is counsel's opt-out
 * timing (OD-W9-22). `baseUrl` (`ENGAGEMENT_UNSUBSCRIBE_BASE_URL`) is the homeowner page that reads
 * the token, confirms and posts; `postUrl` is the API endpoint the `List-Unsubscribe` header names.
 * With any of the three `null` no link can be issued, so the promotional email hand-off is refused
 * `UNSUBSCRIBE_LINK_UNCONFIGURED` before the spend claim. Verifying needs the keyring only.
 */
export interface UnsubscribeLinks {
  readonly keyring: UnsubscribeKeyring;
  readonly lifetimeSeconds: number | null;
  readonly baseUrl: string | null;
  readonly postUrl: string | null;
}
