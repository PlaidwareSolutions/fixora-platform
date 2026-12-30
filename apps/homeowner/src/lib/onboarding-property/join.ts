import type { ApiClient } from '@fixora/api-client';

import { consentIs } from '../privacy/holds';
import { type Commands, type ReadSession, readBack } from './press';
import { WAITLIST_CONSENT_TYPE, WAITLIST_CONSENT_VERSION } from './waitlist-copy';
import { type JoinResult, joinPress } from './waitlist-flow';

/** One press of "Join the waitlist" against the API: what is sent, and what is read to believe it. */
export function joinWaitlist({
  api,
  session,
  commands,
  zip,
  consentGranted,
  granted,
  alive,
}: {
  readonly api: Pick<ApiClient, 'call'>;
  readonly session: ReadSession;
  readonly commands: Commands;
  readonly zip: string;
  /** The consent is on record already: it is not given again. */
  readonly consentGranted: boolean;
  readonly granted: () => void;
  readonly alive: () => boolean;
}): Promise<JoinResult | undefined> {
  // giving the consent and joining twice change nothing on the server, but a kept key would only
  // repeat an old answer after either was undone elsewhere: each press is a request of its own
  commands.forget('grant', 'join');
  return joinPress({
    grant: consentGranted
      ? undefined
      : () =>
          commands.run('grant', zip, (intent) =>
            api.call('grantConsent', {
              params: { consentType: WAITLIST_CONSENT_TYPE },
              body: { policy_or_terms_version: WAITLIST_CONSENT_VERSION },
              ...intent,
            }),
          ),
    consentHeld: () =>
      readBack(
        session,
        (correlationId) => api.call('getEffectiveConsent', { correlationId }),
        consentIs(WAITLIST_CONSENT_TYPE, 'GRANTED'),
      ),
    granted,
    join: () =>
      commands.run('join', zip, (intent) =>
        api.call('joinWaitlist', { body: { postal_code: zip }, ...intent }),
      ),
    entryHeld: () =>
      readBack(
        session,
        (correlationId) => api.call('listMyWaitlistEntries', { correlationId }),
        ({ entries }) => entries.some((entry) => entry.postal_code === zip),
      ),
    alive,
  });
}
