import Link from 'next/link';
import type { ReactNode } from 'react';

import {
  CLOSE_COPY,
  CONSENTS_BEING_PREPARED,
  EXPORT_COPY,
  CONSENT_COPY,
  CONSENT_TYPES,
  DELETION_COPY,
  STEP_UP_COPY,
} from '../../lib/privacy/copy';
import { ROUTES } from '../../lib/routes';
import { Placeholder } from '../placeholder';

/** The day a choice was recorded, as the server's clock (UTC) has it. */
const day = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  year: 'numeric',
  month: 'short',
  day: 'numeric',
});

/**
 * The Account / Privacy screen as a pure view (FIX-ID-006 Part A; Homeowner App Specification
 * sections 4, 10 and 17). Everything it shows comes from the server through its props (client state
 * is never authoritative); every action is a callback. All wording is the draft of
 * `lib/privacy/copy.ts`; each section ends it with "(Placeholder)".
 */

export type ConsentStatus = 'GRANTED' | 'WITHDRAWN' | 'NOT_GRANTED';

export interface ConsentRecordView {
  readonly consent_type: string;
  readonly status: string;
  readonly recorded_at: string;
}

export type DeletionState = 'REQUESTED' | 'CANCELLED' | 'DUE' | 'COMPLETED';

export type ExportState = 'REQUESTED' | 'PREPARING' | 'READY' | 'FAILED' | 'EXPIRED';

export interface PrivacyViewProps {
  /** The latest data export request (FIX-ID-006 Part C), or none. */
  readonly dataExport?: { readonly state: ExportState } | null;
  readonly onRequestExport?: () => void;
  readonly onDownloadExport?: () => void;
  readonly consents: readonly { readonly consent_type: string; readonly status: string }[];
  readonly history: readonly ConsentRecordView[];
  readonly accountStatus: string;
  readonly deletion: { readonly state: DeletionState } | null;
  /** The action in flight, so its button is disabled. */
  readonly pending: string | undefined;
  readonly stepUp: boolean;
  readonly notice: string | undefined;
  readonly failure: ReactNode;
  readonly onGrant: (consentType: string) => void;
  readonly onWithdraw: (consentType: string) => void;
  readonly onClose: () => void;
  readonly onRequestDeletion: () => void;
  readonly onCancelDeletion: () => void;
}

const statusOf = (consents: PrivacyViewProps['consents'], type: string): ConsentStatus => {
  const found = consents.find((consent) => consent.consent_type === type)?.status;
  return found === 'GRANTED' || found === 'WITHDRAWN' ? found : 'NOT_GRANTED';
};

const STATUS_TEXT: Readonly<Record<ConsentStatus, string>> = {
  GRANTED: 'Given',
  WITHDRAWN: 'Withdrawn',
  NOT_GRANTED: 'Not given',
};

function ExportSection(props: PrivacyViewProps) {
  const state = props.dataExport?.state;
  const open = state === 'REQUESTED' || state === 'PREPARING';
  return (
    <section aria-labelledby="export-heading" data-testid="export">
      <h2 id="export-heading">{EXPORT_COPY.heading}</h2>
      <p>
        {EXPORT_COPY.body} <Placeholder status="not-for-release" />
      </p>
      {open ? <p data-testid="export-state">{EXPORT_COPY.preparing}</p> : null}
      {state === 'READY' ? (
        <>
          <p data-testid="export-state">{EXPORT_COPY.ready}</p>
          <button
            type="button"
            disabled={props.pending !== undefined}
            onClick={props.onDownloadExport}
          >
            {EXPORT_COPY.download}
          </button>
        </>
      ) : null}
      {state === 'FAILED' ? <p data-testid="export-state">{EXPORT_COPY.failed}</p> : null}
      {state === 'EXPIRED' ? <p data-testid="export-state">{EXPORT_COPY.expired}</p> : null}
      {open ? null : (
        <button
          type="button"
          disabled={props.pending !== undefined}
          onClick={props.onRequestExport}
        >
          {state === undefined ? EXPORT_COPY.request : EXPORT_COPY.requestAgain}
        </button>
      )}
    </section>
  );
}

function ConsentSection(props: PrivacyViewProps) {
  return (
    <section aria-labelledby="consents-heading" data-testid="consents">
      <h2 id="consents-heading">Your consents</h2>
      <p>
        {CONSENTS_BEING_PREPARED} <Placeholder status="not-for-release" />
      </p>
      <ul className="entries">
        {CONSENT_TYPES.map((type) => {
          const status = statusOf(props.consents, type);
          const records = props.history.filter((record) => record.consent_type === type);
          const copy = CONSENT_COPY[type];
          return (
            <li key={type} data-consent={type}>
              <div className="notice-head">
                <h3>{copy.name}</h3>
                <p>
                  <span className="muted">Current state:</span>{' '}
                  <strong
                    className="chip"
                    data-tone={status === 'GRANTED' ? 'good' : undefined}
                    data-testid={`consent-state-${type}`}
                  >
                    {STATUS_TEXT[status]}
                  </strong>
                </p>
              </div>
              <p className="help">{copy.purpose}</p>
              {status === 'GRANTED' ? (
                <button
                  className="secondary"
                  type="button"
                  disabled={props.pending !== undefined}
                  onClick={() => {
                    props.onWithdraw(type);
                  }}
                >
                  Withdraw {copy.name}
                </button>
              ) : (
                <button
                  className="secondary"
                  type="button"
                  disabled={props.pending !== undefined}
                  onClick={() => {
                    props.onGrant(type);
                  }}
                >
                  Give {copy.name}
                </button>
              )}
              <details className="more">
                <summary>History of {copy.name}</summary>
                {records.length === 0 ? (
                  <p>Nothing recorded yet.</p>
                ) : (
                  <ol aria-label={`History of ${copy.name}`} className="entries">
                    {records.map((record) => (
                      <li key={`${record.recorded_at}-${record.status}`}>
                        {record.status === 'GRANTED' ? 'Given' : 'Withdrawn'} on{' '}
                        <time dateTime={record.recorded_at}>
                          {day.format(new Date(record.recorded_at))}
                        </time>
                      </li>
                    ))}
                  </ol>
                )}
              </details>
            </li>
          );
        })}
      </ul>
      {/* FIX-HO-017 Part 2 (plan D-18): which notices may reach you is set on its own page */}
      <p>
        <Link href={ROUTES.accountPreferences} data-testid="privacy-preferences-link">
          Notification preferences
        </Link>
      </p>
    </section>
  );
}

export function PrivacyView(props: PrivacyViewProps) {
  const closed = props.accountStatus === 'CLOSED';
  const open = props.deletion?.state === 'REQUESTED';
  return (
    <>
      <h1>Privacy</h1>
      <p className="lead">What you agreed to, a copy of your data, and closing your account.</p>
      {props.stepUp ? (
        <section data-state="step_up" role="alert" aria-labelledby="step-up-heading">
          <h2 id="step-up-heading">{STEP_UP_COPY.heading}</h2>
          <p>{STEP_UP_COPY.body}</p>
        </section>
      ) : null}
      {props.failure}
      {props.notice === undefined ? null : <p role="status">{props.notice}</p>}
      {closed ? null : <ConsentSection {...props} />}
      {props.dataExport === undefined ? null : <ExportSection {...props} />}
      {closed ? (
        <section aria-labelledby="closed-heading" data-state="closed">
          <h2 id="closed-heading">Your account is closed</h2>
          <p>
            {CLOSE_COPY.closed} <Placeholder status="not-for-release" />
          </p>
          {props.deletion?.state === 'REQUESTED' ? (
            <>
              <p data-testid="deletion-state">{DELETION_COPY.closedPending}</p>
              <button
                className="secondary"
                type="button"
                disabled={props.pending !== undefined}
                onClick={props.onCancelDeletion}
              >
                {DELETION_COPY.cancel}
              </button>
            </>
          ) : null}
          {props.deletion?.state === 'DUE' ? (
            <p data-testid="deletion-state">{DELETION_COPY.due}</p>
          ) : null}
          {props.deletion === null || props.deletion.state === 'CANCELLED' ? (
            <>
              {props.deletion === null ? null : (
                <p data-testid="deletion-state">Your deletion request was cancelled.</p>
              )}
              <p>{DELETION_COPY.closedAskAgain}</p>
              <button
                className="secondary"
                type="button"
                disabled={props.pending !== undefined}
                onClick={props.onRequestDeletion}
              >
                {DELETION_COPY.request}
              </button>
            </>
          ) : null}
        </section>
      ) : (
        <>
          <section aria-labelledby="deletion-heading" data-testid="deletion">
            <h2 id="deletion-heading">{DELETION_COPY.heading}</h2>
            <p>
              {DELETION_COPY.body} <Placeholder status="not-for-release" />
            </p>
            {props.deletion === null || props.deletion.state === 'CANCELLED' ? (
              <button
                className="secondary"
                type="button"
                disabled={props.pending !== undefined}
                onClick={props.onRequestDeletion}
              >
                {DELETION_COPY.request}
              </button>
            ) : null}
            {open ? (
              <>
                <p data-testid="deletion-state">{DELETION_COPY.requested}</p>
                <p>{DELETION_COPY.needsClosure}</p>
                <button
                  className="secondary"
                  type="button"
                  disabled={props.pending !== undefined}
                  onClick={props.onCancelDeletion}
                >
                  {DELETION_COPY.cancel}
                </button>
              </>
            ) : null}
            {props.deletion?.state === 'DUE' ? (
              <p data-testid="deletion-state">{DELETION_COPY.due}</p>
            ) : null}
            {props.deletion?.state === 'COMPLETED' ? (
              <p data-testid="deletion-state">{DELETION_COPY.completed}</p>
            ) : null}
          </section>
          <section aria-labelledby="close-heading" data-testid="close">
            <h2 id="close-heading">{CLOSE_COPY.heading}</h2>
            <p>
              {CLOSE_COPY.body} <Placeholder status="not-for-release" />
            </p>
            <button
              className="secondary"
              type="button"
              disabled={props.pending !== undefined}
              onClick={props.onClose}
            >
              {CLOSE_COPY.confirm}
            </button>
          </section>
        </>
      )}
    </>
  );
}
