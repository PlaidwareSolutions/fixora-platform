'use client';

import {
  type ApiFailure,
  type ClientState,
  classifyFailure,
  createCorrelation,
} from '@fixora/api-client';
import { useState } from 'react';

import { useServices, useSessionStatus } from '../../lib/app-context';
import { useCommandBook } from '../../lib/onboarding-property/use-command-book';
import { isExpiredAnswer } from '../../lib/commands';
import { changeNotConfirmed } from '../../lib/privacy/copy';
import { accountClosed } from '../../lib/privacy/holds';
import { type PrivacyPage, createPrivacyPresses } from '../../lib/privacy/presses';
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
 * `Idempotency-Key`, shared by the tries of one press, and is called done only once the state read
 * afterwards says so (`presses.ts`). Closing and asking for deletion need a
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

  const presses = createPrivacyPresses({ api, session, commands });
  /** What the page does as a press goes on; `reread` reads what it shows again. */
  const page = (done: string, reread: () => void): PrivacyPage => ({
    began: (step) => {
      setFailure(undefined);
      setStepUp(false);
      setNotice(undefined);
      setSettling(step);
    },
    ended: () => {
      setSettling(undefined);
    },
    done: () => {
      setNotice(done);
    },
    unconfirmed: (read) => {
      setNotice(changeNotConfirmed(read));
    },
    signInAgain: () => {
      setStepUp(true);
    },
    failed: setFailure,
    reread,
  });
  const requestDeletion = (reread: () => void) =>
    presses.requestDeletion(page('Your deletion request is recorded.', reread));
  const requestExport = () =>
    presses.requestExport(
      page('Your request for a copy of your data is recorded.', dataExport.retry),
      dataExport.result.phase === 'success' ? dataExport.result.data.request?.export_id : undefined,
    );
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

  const readClosed = me.result.phase === 'success' && accountClosed(me.result.data);
  // the account reads closed, now or later: what was said of an unclear close is settled
  if (readClosed && !closedNow) {
    setClosedNow(true);
    setFailure(undefined);
  }
  const isClosed = closedNow || readClosed;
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
          void presses.cancelDeletion(
            page('Your deletion request was cancelled. Your account stays closed.', deletion.retry),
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

  const close = () => {
    const shown = page('Your account is closed.', reload);
    let closed = false;
    return presses.close(
      {
        ...shown,
        done: () => {
          closed = true;
          shown.done();
          setClosedNow(true);
        },
        // a closed account may read only its own deletion request
        reread: () => {
          if (closed) deletion.retry();
          else reload();
        },
      },
      version ?? 1,
    );
  };

  const consent = (verb: 'grant' | 'withdraw', type: string) =>
    presses.consent(
      page(verb === 'grant' ? 'The consent was recorded.' : 'The consent was withdrawn.', reload),
      verb,
      type,
    );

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
      onCancelDeletion={() =>
        void presses.cancelDeletion(page('Your deletion request was cancelled.', reload))
      }
    />
  );
}
