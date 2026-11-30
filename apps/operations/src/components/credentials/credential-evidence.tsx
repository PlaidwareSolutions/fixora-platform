'use client';

import type { CredentialEvidenceReadResponse } from '@fixora/api-client';
import { useEffect, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { type CredentialDeps, readCredentialEvidence } from '../../lib/credentials/credential-api';
import type { CredentialRefusal } from '../../lib/credentials/refusals';
import { useShell } from '../../lib/shell-context';
import { pointsAt } from '../review/evidence-panel';
import { CredentialNotice } from './credential-notice';

/**
 * The documents and the typed licence or policy detail of one credential under review (FIX-OPSW-007
 * D-6; FIX-SUP-007 D-2; OD-SUP-007-01 A). Read on an explicit click only: the server audits every
 * read before it signs a link. The answer lives in this component's state only and is dropped at
 * the earliest link expiry, when the reviewer leaves and on a new read. The typed values are
 * RESTRICTED: they are shown here and nowhere else, never reported, logged, put in the address or
 * stored; a link is offered only when it points at the configured evidence origin, as a download.
 */

type Answer = CredentialEvidenceReadResponse;

type State =
  | { readonly phase: 'idle' }
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly answer: Answer }
  | { readonly phase: 'expired' }
  | { readonly phase: 'refused'; readonly refusal: CredentialRefusal };

/** setTimeout cannot take more than a signed 32-bit number of milliseconds. */
const MAX_TIMER_MS = 2_147_483_647;

const TYPED_FIELDS = [
  ['license_number', 'Licence number'],
  ['issuing_authority', 'Issuing authority'],
  ['jurisdiction', 'Jurisdiction'],
  ['carrier_name', 'Insurance carrier'],
  ['policy_number', 'Policy number'],
] as const;

function kilobytes(size: number): string {
  return `${String(Math.max(1, Math.round(size / 1024)))} KB`;
}

export function TypedDetail({ detail }: { readonly detail: Answer['typed_detail'] }) {
  const shown = TYPED_FIELDS.filter(([field]) => detail[field] !== null);
  if (shown.length === 0) {
    return (
      <p data-testid="typed-detail-none">
        No licence or policy detail is shown: the company typed none for this kind of credential, or
        no document is confirmed yet.
      </p>
    );
  }
  return (
    <dl data-testid="typed-detail">
      {shown.map(([field, label]) => (
        <div key={field}>
          <dt>{label}</dt>
          <dd>{detail[field]}</dd>
        </div>
      ))}
    </dl>
  );
}

export function DocumentList({
  evidence,
  origin,
}: {
  readonly evidence: Answer['evidence'];
  readonly origin: string | undefined;
}) {
  if (evidence.length === 0) {
    return (
      <p data-testid="documents-none">No confirmed document is attached to this credential.</p>
    );
  }
  const allowed = (link: string): boolean => pointsAt(origin, link);
  return (
    <>
      {evidence.every((item) => allowed(item.read_url)) ? null : (
        <p className="notice">
          {origin === undefined
            ? 'Documents cannot be opened here: the storage origin is not set for this deployment (hand-off H-11). Their types are listed below.'
            : 'Some links do not point at the configured evidence origin, so they are not offered. Their types are listed below.'}
        </p>
      )}
      <ul data-testid="documents">
        {evidence.map((item, index) => {
          const label = `Document ${String(index + 1)} (${item.content_type}, ${kilobytes(item.size_bytes)})`;
          return (
            <li key={item.evidence_id}>
              {allowed(item.read_url) ? (
                <a
                  href={item.read_url}
                  download
                  rel="noreferrer noopener"
                  referrerPolicy="no-referrer"
                >
                  Download {label}
                </a>
              ) : (
                <span>{label}</span>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

export function CredentialEvidence({
  credentialId,
  deps,
  onBlock,
}: {
  readonly credentialId: string;
  readonly deps: CredentialDeps;
  /** A refusal that replaces the screen (the second factor). */
  readonly onBlock: (refusal: CredentialRefusal) => void;
}) {
  const { settings } = useServices();
  const { degraded } = useShell();
  const [state, setState] = useState<State>({ phase: 'idle' });

  // the answer is dropped at the earliest expiry the server named
  useEffect(() => {
    if (state.phase !== 'ready' || state.answer.evidence.length === 0) return;
    const earliest = Math.min(...state.answer.evidence.map((item) => Date.parse(item.expires_at)));
    const wait = Number.isFinite(earliest) ? Math.max(0, earliest - Date.now()) : 0;
    const timer = setTimeout(
      () => {
        setState({ phase: 'expired' });
      },
      Math.min(wait, MAX_TIMER_MS),
    );
    return () => {
      clearTimeout(timer);
    };
  }, [state]);

  const show = (): void => {
    setState({ phase: 'loading' });
    void readCredentialEvidence(deps, credentialId).then((result) => {
      if (result.ok) {
        setState({ phase: 'ready', answer: result.data });
        return;
      }
      if (result.refusal.effect === 'second_factor') onBlock(result.refusal);
      setState({ phase: 'refused', refusal: result.refusal });
    });
  };

  return (
    <div className="evidence" data-evidence={credentialId}>
      <button
        type="button"
        disabled={degraded !== undefined || state.phase === 'loading'}
        onClick={show}
      >
        {state.phase === 'ready' || state.phase === 'expired'
          ? 'Show documents and typed detail again'
          : 'Show documents and typed detail'}
      </button>
      {state.phase === 'idle' ? (
        <p className="hint">
          Reading them is recorded by the server and issues short-lived links. Do not copy a link, a
          document or a number out of this application.
        </p>
      ) : null}
      {state.phase === 'loading' ? <p role="status">Reading the documents.</p> : null}
      {state.phase === 'expired' ? (
        <p role="status">The links expired and were dropped. Show the documents again.</p>
      ) : null}
      {state.phase === 'refused' ? <CredentialNotice refusal={state.refusal} /> : null}
      {state.phase === 'ready' ? (
        <div data-testid="evidence-answer">
          <TypedDetail detail={state.answer.typed_detail} />
          <DocumentList evidence={state.answer.evidence} origin={settings.evidenceOrigin} />
        </div>
      ) : null}
    </div>
  );
}
