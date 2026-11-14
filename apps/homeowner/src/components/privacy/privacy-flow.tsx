'use client';

import type { ApiFailure, ClientState } from '@fixora/api-client';
import { useState } from 'react';

import { useServices, useSessionStatus } from '../../lib/app-context';
import { useCommandBook } from '../../lib/onboarding-property/use-command-book';
import { useLoad } from '../../lib/use-server';
import { StateView } from '../state-view';
import { PrivacyView } from './privacy-view';

interface Failure {
  readonly state: ClientState;
  readonly failure: ApiFailure;
}

/**
 * `/account/privacy` (FIX-ID-006 Part A). Reads the effective consents, their history, the account
 * and the deletion request from the server; every change is a server command with its own
 * `Idempotency-Key` kept across retries of the same action. Closing and asking for deletion need a
 * sign-in from the last 15 minutes (ADR-0014): a refused answer shows the "sign in again" step and
 * changes nothing; the client never decides recency itself. Nothing is stored in the browser.
 */
export function PrivacyFlow() {
  const { api } = useServices();
  const status = useSessionStatus();
  const me = useLoad(
    (correlationId) => api.call('getCurrentUserContext', { correlationId }),
    'privacy-me',
  );
  const consents = useLoad(
    (correlationId) => api.call('getEffectiveConsent', { correlationId }),
    'privacy-consents',
  );
  const history = useLoad(
    (correlationId) => api.call('getConsentHistory', { correlationId }),
    'privacy-history',
  );
  const deletion = useLoad(
    (correlationId) => api.call('getAccountDeletionStatus', { correlationId }),
    'privacy-deletion',
  );
  const reload = () => {
    me.retry();
    consents.retry();
    history.retry();
    deletion.retry();
  };
  const commands = useCommandBook(reload);
  const [failure, setFailure] = useState<Failure | undefined>(undefined);
  const [stepUp, setStepUp] = useState(false);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  // set from the server's own answer to the closure: a closed account may read nothing but itself
  const [closedNow, setClosedNow] = useState(false);

  const isClosed =
    closedNow || (me.result.phase === 'success' && me.result.data.account_status === 'CLOSED');
  if (isClosed) {
    // a closed account may read and cancel only its own deletion request (closing opened it)
    if (deletion.result.phase === 'error') {
      return (
        <StateView
          state={deletion.result.state}
          reference={deletion.result.failure.correlationId}
          onRetry={deletion.retry}
        />
      );
    }
    if (deletion.result.phase !== 'success') return <StateView state="loading" />;
    const cancelClosed = async () => {
      setFailure(undefined);
      setNotice(undefined);
      const outcome = await commands.run('cancel-deletion', 'cancel-deletion', (intent) =>
        api.call('cancelAccountDeletion', {
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
      );
      if (outcome.ok) {
        setNotice('Your deletion request was cancelled. Your account stays closed.');
        deletion.retry();
      } else setFailure({ state: outcome.state, failure: outcome.failure });
    };
    const requestClosed = async () => {
      setFailure(undefined);
      setNotice(undefined);
      setStepUp(false);
      const outcome = await commands.run('request-deletion', 'request-deletion', (intent) =>
        api.call('requestAccountDeletion', {
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
      );
      if (outcome.ok) {
        setNotice('Your deletion request is recorded.');
        deletion.retry();
      } else if (outcome.state === 'session_expired') setStepUp(true);
      else setFailure({ state: outcome.state, failure: outcome.failure });
    };
    return (
      <PrivacyView
        consents={[]}
        history={[]}
        accountStatus="CLOSED"
        deletion={deletion.result.data.request}
        pending={commands.pending}
        stepUp={stepUp && status === 'session_expired'}
        notice={notice}
        failure={
          failure === undefined ? null : (
            <StateView state={failure.state} reference={failure.failure.correlationId} />
          )
        }
        onGrant={() => undefined}
        onWithdraw={() => undefined}
        onClose={() => undefined}
        onRequestDeletion={() => void requestClosed()}
        onCancelDeletion={() => void cancelClosed()}
      />
    );
  }

  const loads = [me, consents, history, deletion];
  for (const load of loads) {
    if (load.result.phase === 'error') {
      return (
        <StateView
          state={load.result.state}
          reference={load.result.failure.correlationId}
          onRetry={reload}
        />
      );
    }
  }
  if (
    me.result.phase !== 'success' ||
    consents.result.phase !== 'success' ||
    history.result.phase !== 'success' ||
    deletion.result.phase !== 'success'
  ) {
    return <StateView state="loading" />;
  }
  const context = me.result.data;
  if (!context.registered || context.account_status === undefined) {
    return <StateView state="not_registered" />;
  }
  const accountStatus = context.account_status;
  const version = context.version;

  async function act<T>(
    step: string,
    done: string,
    send: Parameters<typeof commands.run<T>>[2],
    closes = false,
  ): Promise<void> {
    setFailure(undefined);
    setStepUp(false);
    setNotice(undefined);
    const outcome = await commands.run(step, step, send);
    if (outcome.ok) {
      setNotice(done);
      if (closes) {
        setClosedNow(true);
        deletion.retry();
      } else reload();
      return;
    }
    // a stale sign-in is a session_expired answer: the session controller flags it and the in-place
    // sign-in panel appears; the action is chosen again afterwards
    if (outcome.state === 'session_expired') setStepUp(true);
    else setFailure({ state: outcome.state, failure: outcome.failure });
  }

  const consent = (verb: 'grant' | 'withdraw', type: string) =>
    act(
      `${verb}:${type}`,
      verb === 'grant' ? 'The consent was recorded.' : 'The consent was withdrawn.',
      (intent) =>
        api.call(verb === 'grant' ? 'grantConsent' : 'withdrawConsent', {
          params: { consentType: type },
          body: {},
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
    );

  return (
    <PrivacyView
      consents={consents.result.data.consents}
      history={history.result.data.history}
      accountStatus={accountStatus}
      deletion={deletion.result.data.request}
      pending={commands.pending}
      stepUp={stepUp && status === 'session_expired'}
      notice={notice}
      failure={
        failure === undefined ? null : (
          <StateView
            state={failure.state}
            reference={failure.failure.correlationId}
            onRetry={() => {
              setFailure(undefined);
            }}
          />
        )
      }
      onGrant={(type) => void consent('grant', type)}
      onWithdraw={(type) => void consent('withdraw', type)}
      onClose={() =>
        void act(
          'close',
          'Your account is closed.',
          (intent) =>
            api.call('closeOwnAccount', {
              body: { expected_version: version ?? 1 },
              idempotencyKey: intent.idempotencyKey,
              correlationId: intent.correlationId,
            }),
          true,
        )
      }
      onRequestDeletion={() =>
        void act('request-deletion', 'Your deletion request is recorded.', (intent) =>
          api.call('requestAccountDeletion', {
            idempotencyKey: intent.idempotencyKey,
            correlationId: intent.correlationId,
          }),
        )
      }
      onCancelDeletion={() =>
        void act('cancel-deletion', 'Your deletion request was cancelled.', (intent) =>
          api.call('cancelAccountDeletion', {
            idempotencyKey: intent.idempotencyKey,
            correlationId: intent.correlationId,
          }),
        )
      }
    />
  );
}
