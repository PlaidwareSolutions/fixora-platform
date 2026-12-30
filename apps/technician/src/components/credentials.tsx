'use client';

import { dayText } from '@fixora/shared-types';
import Link from 'next/link';
import { useRef, useState } from 'react';

import { useServices } from '../lib/app-context';
import { type TechnicianContext, loadTechnicianContext } from '../lib/context';
import {
  type CredentialAlert,
  type CredentialStatusView,
  alertsOf,
  credentialStatusCopy,
  kindWord,
  loadCredentialStatus,
  isKnownReason,
  reasonWords,
} from '../lib/credentials';
import { ROUTES } from '../lib/routes';
import { useKeepFocus } from '../lib/use-keep-focus';
import { useLoad, useReturn } from '../lib/use-load';
import { StateView } from './state-view';

/**
 * The technician's credential status (FIX-TECH-014 plan D-1 to D-9): the alerts, Fixora's answer to
 * "can you take new work?" with its reasons, and (on `/credentials`) the credentials the technician
 * holds. Everything shown comes from one server read of one technician record; a failed read shows
 * its error and never an earlier answer, so no "Yes" and no "nothing needs your attention" is ever
 * drawn from a stale or absent view.
 */

function AlertText({ alert }: { readonly alert: CredentialAlert }) {
  if (alert.kind === 'suspended') {
    return (
      <>
        Your profile is suspended, so you cannot take work. Ask your company or Fixora support why.
      </>
    );
  }
  if (alert.kind === 'blocked') {
    return (
      <>Fixora has placed a block on your profile, so you cannot take work. Ask Fixora support.</>
    );
  }
  return (
    <>
      Your {kindWord(alert.credential.kind).toLowerCase()} <code>{alert.credential.code}</code> has
      expired. Ask your company to send Fixora the renewed one.
    </>
  );
}

export function CredentialAlerts({
  view,
  headingId,
}: {
  readonly view: CredentialStatusView;
  readonly headingId: string;
}) {
  const alerts = alertsOf(view);
  if (alerts.length === 0) return null;
  return (
    <section aria-labelledby={headingId} data-testid="credential-alerts">
      <h3 id={headingId}>Needs your attention</h3>
      <ul className="alerts">
        {alerts.map((alert) => (
          <li
            key={alert.kind === 'expired' ? `expired-${alert.credential.id}` : alert.kind}
            className="notice"
            data-tone="blocked"
            data-testid="credential-alert"
            data-alert={alert.kind}
          >
            <AlertText alert={alert} />
          </li>
        ))}
      </ul>
    </section>
  );
}

export function EligibilityAnswer({
  view,
  checking = false,
}: {
  readonly view: CredentialStatusView;
  /** It is being read again: a "Yes" is not repeated until the server says it again. */
  readonly checking?: boolean;
}) {
  if (checking && view.eligible) {
    return (
      <p data-testid="eligibility-checking">
        Can you take new work? <strong>Checking...</strong>
      </p>
    );
  }
  return (
    <>
      <p data-testid="eligibility-answer" data-eligible={view.eligible ? 'true' : 'false'}>
        Can you take new work?{' '}
        <strong>{view.eligible ? 'Yes, Fixora says you can.' : 'No, Fixora says not now.'}</strong>
        {checking ? <span data-testid="eligibility-checking"> Checking...</span> : null}
      </p>
      {view.eligible || view.reasons.length === 0 ? null : (
        <ul aria-label="Why not" data-testid="eligibility-reasons">
          {view.reasons.map((code) => (
            <li key={code} data-testid="eligibility-reason" data-reason={code}>
              {reasonWords(code)}
              {isKnownReason(code) ? null : (
                <>
                  {' '}
                  <code data-testid="eligibility-reason-code">{code}</code>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function CredentialList({
  view,
  headingId,
}: {
  readonly view: CredentialStatusView;
  readonly headingId: string;
}) {
  return (
    <section aria-labelledby={headingId}>
      <h3 id={headingId}>Your credentials</h3>
      {view.credentials.length === 0 ? (
        <p data-testid="credentials-empty">
          Fixora holds no credential of yours. Your company sends Fixora your credentials.
        </p>
      ) : (
        <ul className="credentials" data-testid="credential-list">
          {view.credentials.map((credential) => {
            const copy = credentialStatusCopy(credential.status);
            return (
              <li key={credential.id} data-testid="credential-row">
                <span>{kindWord(credential.kind)}</span> <code>{credential.code}</code>:{' '}
                <span className="badge" data-tone={copy.tone} data-testid="credential-state">
                  {copy.heading}
                </span>
                {credential.expiresAt === null ? null : (
                  <>
                    {' '}
                    {/* a day, kept as its midnight in UTC: the same day in every zone */}
                    <span data-testid="credential-expiry">
                      (expiry date {dayText(credential.expiresAt, 'UTC')})
                    </span>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

const VISUALLY_HIDDEN = {
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
} as const;

/** One sentence for the polite live region: what the latest answer says, from that answer only. */
function summaryOf(view: CredentialStatusView): string {
  const alerts = alertsOf(view).length;
  const answer = view.eligible ? 'Fixora says you can take new work.' : 'Fixora says not now.';
  return alerts === 0 ? answer : `${answer} ${String(alerts)} item(s) need your attention.`;
}

const NOT_AVAILABLE: ReadonlySet<string> = new Set(['forbidden', 'not_found']);

export function CredentialStatusPanel({
  technicianId,
  contractorName,
  full,
}: {
  readonly technicianId: string;
  readonly contractorName: string | undefined;
  /**
   * `/credentials` shows the list of credentials under the company's name; Today shows the alerts and
   * the answer inside the company's card, which names it already.
   */
  readonly full: boolean;
}) {
  const { api } = useServices();
  // a read that fails on the way back shows its error: no "Yes" is ever drawn from an earlier answer
  const { result, retry, refresh, checking, since } = useLoad(
    (correlationId) => loadCredentialStatus(api, technicianId, correlationId),
    `credential-status-${technicianId}`,
  );
  useReturn(refresh);
  const box = useRef<HTMLElement>(null);
  useKeepFocus(box);
  const id = `credentials-${technicianId}`;
  // the live region speaks after "Check with Fixora again" and when a return to the page brought news,
  // never on the first read
  const [asked, setAsked] = useState(false);
  const again = () => {
    setAsked(true);
    retry();
  };
  const title = contractorName ?? 'Your company';
  const checkAgain = (
    <button
      type="button"
      className={full ? undefined : 'secondary'}
      onClick={again}
      data-testid="credential-refresh"
    >
      Check with Fixora again
    </button>
  );
  let body;
  if (result.phase === 'loading') {
    body = <StateView state="loading" />;
  } else if (result.phase === 'error') {
    body = NOT_AVAILABLE.has(result.state) ? (
      <section className="state" data-testid="credential-status-unavailable">
        <p>
          Your credential status is not available here. Ask your company or Fixora support if this
          is not expected.
        </p>
      </section>
    ) : (
      <div data-testid="credential-status-error">
        <p>We could not check your credentials right now, so nothing is shown.</p>
        <StateView state={result.state} reference={result.failure.correlationId} onRetry={again} />
      </div>
    );
  } else {
    const view = result.data;
    body = (
      <>
        <CredentialAlerts view={view} headingId={`${id}-alerts`} />
        <EligibilityAnswer view={view} checking={checking} />
        {full ? <CredentialList view={view} headingId={`${id}-list`} /> : null}
        {full ? null : (
          <p>
            <Link href={ROUTES.credentials}>See your credentials</Link>
          </p>
        )}
        {checkAgain}
      </>
    );
  }
  let said = '';
  if (result.phase === 'success') {
    const now = summaryOf(result.data);
    const news =
      since?.failed === true || (since?.data !== undefined && summaryOf(since.data) !== now);
    if (asked || news) said = now;
  } else if (result.phase === 'error' && NOT_AVAILABLE.has(result.state) && since !== undefined) {
    // every other error is an alert of its own
    said = 'Your credential status is not available here.';
  }
  return (
    <section
      className="credential-status"
      aria-labelledby={id}
      aria-busy={result.phase === 'loading' || checking}
      tabIndex={-1}
      ref={box}
      data-testid="credential-status"
      data-technician-id={technicianId}
      data-phase={result.phase}
    >
      {full ? <h2 id={id}>Credentials and eligibility: {title}</h2> : <h3 id={id}>New work</h3>}
      <div
        aria-live="polite"
        aria-atomic="true"
        data-testid="credential-live"
        style={VISUALLY_HIDDEN}
      >
        {said}
      </div>
      {body}
    </section>
  );
}

/** The credential panels of every technician profile of the person, in the full view. */
export function CredentialPanels({ context }: { readonly context: TechnicianContext }) {
  if (context.kind === 'none') return null;
  return (
    <>
      {context.profiles.map((profile) => (
        <CredentialStatusPanel
          key={profile.technician.id}
          technicianId={profile.technician.id}
          contractorName={profile.contractorName}
          full
        />
      ))}
    </>
  );
}

/**
 * `/credentials`: who the person is as a technician (the context reads), then one panel per
 * technician record. A failed context read shows its error and nothing else.
 */
export function CredentialsScreen() {
  const { api } = useServices();
  const { result, retry } = useLoad(
    (correlationId) => loadTechnicianContext(api, correlationId),
    'credentials-context',
  );
  if (result.phase === 'loading') return <StateView state="loading" />;
  if (result.phase === 'error') {
    return (
      <StateView state={result.state} reference={result.failure.correlationId} onRetry={retry} />
    );
  }
  if (result.data.kind === 'none') {
    return (
      <section className="state" data-state="no_technician_profile">
        <p>There is no technician profile for your account, so there are no credentials to show.</p>
      </section>
    );
  }
  return <CredentialPanels context={result.data} />;
}
