'use client';

import {
  type ApiFailure,
  type ApiResult,
  type ClientState,
  classifyFailure,
  createCorrelation,
} from '@fixora/api-client';
import { useState } from 'react';

import { useServices, useSessionStatus } from '../../lib/app-context';
import { useCommandBook } from '../../lib/onboarding-property/use-command-book';
import { isExpiredAnswer } from '../../lib/commands';
import { confirmPress, mayHaveWorked, readBack } from '../../lib/onboarding-property/press';
import { CHANGE_NOT_CONFIRMED, CONSENT_WORDING } from '../../lib/privacy/copy';
import { consentIs, deletionAsked, deletionCancelled, exportAsked } from '../../lib/privacy/holds';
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
 * `Idempotency-Key`, shared by the tries of one press, and is called done only once the state read
 * afterwards says so (`press.ts`). Closing and asking for deletion need a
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
  const [failure, setFailure] = useState<Failure | undefined>(undefined);
  const [stepUp, setStepUp] = useState(false);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  // the read after an answer: no other press meanwhile
  const [settling, setSettling] = useState<string | undefined>(undefined);
  const pending = commands.pending ?? settling;
  // set from the server's own answer to the closure: a closed account may read nothing but itself
  const [closedNow, setClosedNow] = useState(false);

  /**
   * One press: a command whose repeat changes nothing on the server, so each press has a key of its
   * own (a kept key would only bring back the answer of an earlier press). "Done" is said only when
   * the server's state, read afterwards, is what was asked for: an answer may be the repeat of a try
   * whose effect was undone on another device meanwhile, and a try without an answer may have worked.
   */
  async function press<T, S>({
    step,
    done,
    send,
    read,
    holds,
    after,
  }: {
    readonly step: string;
    readonly done: string;
    readonly send: Parameters<typeof commands.run<T>>[2];
    readonly read: (correlationId: string) => Promise<ApiResult<S>>;
    readonly holds: (held: S) => boolean;
    /** Reads what the page shows again. */
    readonly after: () => void;
  }): Promise<void> {
    setFailure(undefined);
    setStepUp(false);
    setNotice(undefined);
    commands.forget(step);
    setSettling(step);
    const outcome = await commands.run(step, step, send);
    const settled = await confirmPress(outcome, () => readBack(session, read, holds));
    setSettling(undefined);
    if (settled === 'done') setNotice(done);
    else if (settled === 'unconfirmed') setNotice(CHANGE_NOT_CONFIRMED);
    // a stale sign-in is a session_expired answer: the session controller flags it and the in-place
    // sign-in panel appears; the action is chosen again afterwards
    else if (!outcome.ok && outcome.state === 'session_expired') setStepUp(true);
    else if (!outcome.ok) setFailure({ state: outcome.state, failure: outcome.failure });
    if (outcome.ok || mayHaveWorked(outcome)) after();
  }
  const readDeletion = (correlationId: string) =>
    api.call('getAccountDeletionStatus', { correlationId });
  const requestDeletion = (after: () => void) =>
    press({
      step: 'request-deletion',
      done: 'Your deletion request is recorded.',
      send: (intent) =>
        api.call('requestAccountDeletion', {
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
      read: readDeletion,
      holds: deletionAsked,
      after,
    });
  const cancelDeletion = (done: string, after: () => void) =>
    press({
      step: 'cancel-deletion',
      done,
      send: (intent) =>
        api.call('cancelAccountDeletion', {
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
      read: readDeletion,
      holds: deletionCancelled,
      after,
    });
  const requestExport = () =>
    press({
      step: 'request-export',
      done: 'Your request for a copy of your data is recorded.',
      send: (intent) =>
        api.call('requestDataExport', {
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
      read: (correlationId) => api.call('getPrivacyExportStatus', { correlationId }),
      holds: exportAsked(
        dataExport.result.phase === 'success'
          ? dataExport.result.data.request?.export_id
          : undefined,
      ),
      after: dataExport.retry,
    });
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
    return (
      <PrivacyView
        consents={[]}
        history={[]}
        accountStatus="CLOSED"
        deletion={deletion.result.data.request}
        pending={pending}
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
        onRequestDeletion={() => void requestDeletion(deletion.retry)}
        onCancelDeletion={() =>
          void cancelDeletion(
            'Your deletion request was cancelled. Your account stays closed.',
            deletion.retry,
          )
        }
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

  const close = async (): Promise<void> => {
    setFailure(undefined);
    setStepUp(false);
    setNotice(undefined);
    // closing is final: a repeated answer of an earlier try stays true, so this step keeps its key
    const outcome = await commands.run('close', 'close', (intent) =>
      api.call('closeOwnAccount', {
        body: { expected_version: version ?? 1 },
        idempotencyKey: intent.idempotencyKey,
        correlationId: intent.correlationId,
      }),
    );
    if (outcome.ok) {
      setNotice('Your account is closed.');
      setClosedNow(true);
      deletion.retry();
      return;
    }
    if (outcome.state === 'session_expired') setStepUp(true);
    else setFailure({ state: outcome.state, failure: outcome.failure });
    // it may have worked: a closed account is then shown as closed
    if (mayHaveWorked(outcome)) reload();
  };

  const consent = (verb: 'grant' | 'withdraw', type: string) =>
    press({
      step: `${verb}:${type}`,
      done: verb === 'grant' ? 'The consent was recorded.' : 'The consent was withdrawn.',
      send: (intent) =>
        api.call(verb === 'grant' ? 'grantConsent' : 'withdrawConsent', {
          params: { consentType: type },
          // a grant is recorded with the words it was given under; a withdrawal needs none
          body:
            verb === 'grant' ? { policy_or_terms_version: wordingVersion(CONSENT_WORDING) } : {},
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
      read: (correlationId) => api.call('getEffectiveConsent', { correlationId }),
      holds: consentIs(type, verb === 'grant' ? 'GRANTED' : 'WITHDRAWN'),
      after: reload,
    });

  return (
    <PrivacyView
      consents={consents.result.data.consents}
      history={history.result.data.history}
      accountStatus={accountStatus}
      deletion={deletion.result.data.request}
      pending={pending}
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
      onClose={() => void close()}
      onRequestDeletion={() => void requestDeletion(reload)}
      onCancelDeletion={() => void cancelDeletion('Your deletion request was cancelled.', reload)}
    />
  );
}
