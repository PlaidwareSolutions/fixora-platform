'use client';

import {
  type ApiFailure,
  type ClientState,
  classifyFailure,
  createCorrelation,
} from '@fixora/api-client';
import { useEffect, useState } from 'react';

import { useServices, useSessionStatus } from '../../lib/app-context';
import { useCommandBook } from '../../lib/onboarding-property/use-command-book';
import { isExpiredAnswer } from '../../lib/commands';
import { CONSENT_WORDING } from '../../lib/privacy/copy';
import { useLoad } from '../../lib/use-server';
import { wordingVersion } from '../../lib/wording-version';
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
  const { api, session } = useServices();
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
  const dataExport = useLoad(
    (correlationId) => api.call('getPrivacyExportStatus', { correlationId }),
    'privacy-export',
  );
  const reload = () => {
    dataExport.retry();
    me.retry();
    consents.retry();
    history.retry();
    deletion.retry();
  };
  const commands = useCommandBook(reload);
  // what the server holds was read again: a later request is a new one, never the replay of an old
  const { forget } = commands;
  const deletionRead = deletion.result.phase === 'success' ? deletion.result.data : undefined;
  const exportRead = dataExport.result.phase === 'success' ? dataExport.result.data : undefined;
  useEffect(() => {
    if (deletionRead !== undefined) forget('request-deletion', 'cancel-deletion');
  }, [deletionRead, forget]);
  useEffect(() => {
    if (exportRead !== undefined) forget('request-export');
  }, [exportRead, forget]);
  const [failure, setFailure] = useState<Failure | undefined>(undefined);
  const [stepUp, setStepUp] = useState(false);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  // set from the server's own answer to the closure: a closed account may read nothing but itself
  const [closedNow, setClosedNow] = useState(false);

  const requestExport = async () => {
    setFailure(undefined);
    setStepUp(false);
    setNotice(undefined);
    const outcome = await commands.run('request-export', 'request-export', (intent) =>
      api.call('requestDataExport', {
        idempotencyKey: intent.idempotencyKey,
        correlationId: intent.correlationId,
      }),
    );
    if (outcome.ok) {
      setNotice('Your request for a copy of your data is recorded.');
      dataExport.retry();
    } else if (outcome.state === 'session_expired') setStepUp(true);
    else setFailure({ state: outcome.state, failure: outcome.failure });
  };
  const downloadExport = async () => {
    setFailure(undefined);
    setStepUp(false);
    setNotice(undefined);
    // the download link is not idempotent (a stored response would keep the bearer link): no key
    const { correlationId } = createCorrelation();
    const answer = await session.withRenewal(
      () => api.call('issueExportDownloadLink', { correlationId }),
      isExpiredAnswer,
    );
    if (answer.ok) {
      // a short-lived signed read: opened once, never stored or logged by the app
      window.location.assign(answer.data.download_url);
      return;
    }
    const state = classifyFailure(answer.failure);
    if (state === 'session_expired') setStepUp(true);
    else if (state === 'not_found') dataExport.retry();
    else setFailure({ state, failure: answer.failure });
  };
  const exportProps =
    dataExport.result.phase === 'success'
      ? {
          dataExport: dataExport.result.data.request,
          onRequestExport: () => void requestExport(),
          onDownloadExport: () => void downloadExport(),
        }
      : {};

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
          pageHeading="Privacy"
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
        {...exportProps}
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
          pageHeading="Privacy"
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
    return <StateView state="not_registered" pageHeading="Privacy" />;
  }
  const accountStatus = context.account_status;
  const version = context.version;

  async function act<T>(
    step: string,
    done: string,
    send: Parameters<typeof commands.run<T>>[2],
    { closes = false, repeats = false }: { closes?: boolean; repeats?: boolean } = {},
  ): Promise<void> {
    setFailure(undefined);
    setStepUp(false);
    setNotice(undefined);
    const outcome = await commands.run(step, step, send);
    // giving or withdrawing twice changes nothing on the server, but a kept key would only repeat an
    // old answer after the consent moved the other way: each press is a request of its own
    if (repeats) commands.forget(step);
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
          // a grant is recorded with the words it was given under; a withdrawal needs none
          body:
            verb === 'grant' ? { policy_or_terms_version: wordingVersion(CONSENT_WORDING) } : {},
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
      { repeats: true },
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
      {...exportProps}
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
          { closes: true },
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
