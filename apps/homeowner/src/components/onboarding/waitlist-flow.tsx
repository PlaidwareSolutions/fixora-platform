'use client';

import type { ApiFailure, ClientState } from '@fixora/api-client';
import { useRef, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { useCommandBook } from '../../lib/onboarding-property/use-command-book';
import {
  WAITLIST_CONSENT_TYPE,
  WAITLIST_CONSENT_VERSION,
} from '../../lib/onboarding-property/waitlist-copy';
import {
  type WaitlistStep,
  waitlistStepText,
} from '../../lib/onboarding-property/waitlist-failure';
import { withdrawSequence } from '../../lib/onboarding-property/waitlist-flow';
import { useLoad } from '../../lib/use-server';
import { StateView } from '../state-view';
import { type WaitlistDone, WaitlistView } from './waitlist-view';

interface Failure {
  readonly state: ClientState;
  readonly failure: ApiFailure;
  readonly step: WaitlistStep;
}

/** `/waitlist`: Leave per entry, and Withdraw (leave each, then withdraw), FIX-HO-002 D7. */
export function WaitlistFlow() {
  const { api } = useServices();
  const entries = useLoad(
    (correlationId) => api.call('listMyWaitlistEntries', { correlationId }),
    'waitlist',
  );
  const consents = useLoad(
    (correlationId) => api.call('getEffectiveConsent', { correlationId }),
    'consent',
  );
  const reload = () => {
    entries.retry();
    consents.retry();
  };
  const commands = useCommandBook(reload);
  const [failure, setFailure] = useState<Failure | undefined>(undefined);
  // what the last press did: said once the server's answer is read again, never before
  const [done, setDone] = useState<WaitlistDone | undefined>(undefined);
  const lastAction = useRef<() => void>(() => undefined);

  if (entries.result.phase === 'error')
    return (
      <StateView
        state={entries.result.state}
        reference={entries.result.failure.correlationId}
        onRetry={entries.retry}
        pageHeading="Your waitlist"
      />
    );
  if (consents.result.phase === 'error')
    return (
      <StateView
        state={consents.result.state}
        reference={consents.result.failure.correlationId}
        onRetry={consents.retry}
        pageHeading="Your waitlist"
      />
    );
  if (entries.result.phase === 'loading' || consents.result.phase === 'loading')
    return <StateView state="loading" />;

  const list = entries.result.data.entries;
  const granted = consents.result.data.consents.some(
    (consent) => consent.consent_type === WAITLIST_CONSENT_TYPE && consent.status === 'GRANTED',
  );

  const leave = async (entryId: string, inWithdraw = false): Promise<boolean> => {
    const outcome = await commands.run(`leave:${entryId}`, entryId, (intent) =>
      api.call('leaveWaitlist', {
        params: { entryId },
        idempotencyKey: intent.idempotencyKey,
        correlationId: intent.correlationId,
      }),
    );
    if (!outcome.ok) {
      // an entry that is already gone is gone: re-read instead of failing the sequence
      const gone = outcome.state === 'not_found';
      if (!gone) {
        setFailure({
          state: outcome.state,
          failure: outcome.failure,
          step: inWithdraw ? 'withdraw-leave' : 'leave',
        });
        return false;
      }
    }
    return true;
  };

  const onLeave = async (entryId: string): Promise<void> => {
    lastAction.current = () => void onLeave(entryId);
    setFailure(undefined);
    setDone(undefined);
    const zip = list.find((entry) => entry.waitlist_entry_id === entryId)?.postal_code;
    if ((await leave(entryId)) && zip !== undefined) setDone({ kind: 'left', entryId, zip });
    reload();
  };

  const onWithdraw = async (): Promise<void> => {
    lastAction.current = () => void onWithdraw();
    setFailure(undefined);
    setDone(undefined);
    const withdrawn = await withdrawSequence(
      list.map((entry) => entry.waitlist_entry_id),
      {
        leave: (entryId) => leave(entryId, true),
        withdraw: async () => {
          const outcome = await commands.run('withdraw', WAITLIST_CONSENT_TYPE, (intent) =>
            api.call('withdrawConsent', {
              params: { consentType: WAITLIST_CONSENT_TYPE },
              body: { policy_or_terms_version: WAITLIST_CONSENT_VERSION },
              idempotencyKey: intent.idempotencyKey,
              correlationId: intent.correlationId,
            }),
          );
          // withdrawing twice changes nothing on the server, but a kept key would only repeat an old
          // answer after the consent was given again: each press is a request of its own
          commands.forget('withdraw');
          if (!outcome.ok) {
            setFailure({ state: outcome.state, failure: outcome.failure, step: 'withdraw' });
            return false;
          }
          return true;
        },
      },
    );
    if (withdrawn.done) setDone({ kind: 'withdrawn' });
    reload();
  };

  return (
    <WaitlistView
      entries={list}
      consentGranted={granted}
      busy={commands.pending !== undefined}
      done={done}
      onLeave={(id) => void onLeave(id)}
      onWithdraw={() => void onWithdraw()}
    >
      {failure === undefined ? null : (
        <>
          <p role="alert" data-testid="withdraw-step">
            {waitlistStepText(failure.step, failure.failure)}
          </p>
          <StateView
            state={failure.state}
            change
            reference={failure.failure.correlationId}
            alwaysRetry
            onRetry={() => {
              lastAction.current();
            }}
          />
        </>
      )}
    </WaitlistView>
  );
}
