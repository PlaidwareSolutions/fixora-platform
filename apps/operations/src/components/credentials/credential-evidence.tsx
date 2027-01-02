'use client';

import { ReadButton, Told } from '@fixora/staff-shell';
import type { CredentialEvidenceReadResponse } from '@fixora/api-client';
import { useEffect, useState } from 'react';

import { useServices } from '../../lib/app-context';
import {
  type CredentialDeps,
  type CredentialResult,
  readCredentialEvidence,
} from '../../lib/credentials/credential-api';
import type { CredentialRefusal } from '../../lib/credentials/refusals';
import { useShell } from '../../lib/shell-context';
import { pointsAt } from '../review/evidence-panel';
import { CredentialNotice } from './credential-notice';
import { Fact, Loading } from '../blocks';

/**
 * The documents and the typed licence or policy detail of one credential under review (FIX-OPSW-007
 * D-6; FIX-SUP-007 D-2; OD-SUP-007-01 A). Read on an explicit click only: the server audits every
 * read before it signs a link. The answer lives in this component's state only and is dropped at
 * the earliest link expiry, when the reviewer leaves and on a new read. The typed values are
 * RESTRICTED: they are shown here and nowhere else, never reported, logged, put in the address or
 * stored; a link is offered only when it points at the configured evidence origin, as a download.
 */

type Answer = CredentialEvidenceReadResponse;

export type State =
  | { readonly phase: 'idle' }
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly answer: Answer }
  | { readonly phase: 'expired' }
  | { readonly phase: 'refused'; readonly refusal: CredentialRefusal };

/** setTimeout cannot take more than a signed 32-bit number of milliseconds. */
const MAX_TIMER_MS = 2_147_483_647;

const TYPED_FIELDS = [
  ['license_number', 'License number'],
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
        No license or policy detail is shown: the company typed none for this kind of credential, or
        no document is confirmed yet.
      </p>
    );
  }
  return (
    <dl className="facts" data-testid="typed-detail">
      {shown.map(([field, label]) => (
        <Fact key={field} label={label}>
          {detail[field]}
        </Fact>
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
      <ul className="plain-rows" data-testid="documents">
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

/**
 * One explicit read and what its answer does (review round item 1): a success is shown; the second
 * factor replaces the screen; a refusal whose text says the record was read again (the credential is
 * no longer under review, or it or its technician is gone: effect `refetch`) reads the workbench again,
 * so the text is true; every refusal is shown in place.
 */
export async function evidenceRead(
  read: () => Promise<CredentialResult<Answer>>,
  on: {
    readonly onBlock: (refusal: CredentialRefusal) => void;
    readonly onRefetch: () => void;
  },
): Promise<State> {
  const result = await read();
  if (result.ok) return { phase: 'ready', answer: result.data };
  if (result.refusal.effect === 'second_factor') on.onBlock(result.refusal);
  else if (result.refusal.effect === 'refetch') on.onRefetch();
  return { phase: 'refused', refusal: result.refusal };
}

export function CredentialEvidence({
  credentialId,
  deps,
  onBlock,
  onRefetch,
}: {
  readonly credentialId: string;
  readonly deps: CredentialDeps;
  /** A refusal that replaces the screen (the second factor). */
  readonly onBlock: (refusal: CredentialRefusal) => void;
  /** Read the workbench again (the server's answer says the record is not as shown). */
  readonly onRefetch: () => void;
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
    void evidenceRead(() => readCredentialEvidence(deps, credentialId), {
      onBlock,
      onRefetch,
    }).then(setState);
  };

  return (
    <div className="evidence" data-evidence={credentialId}>
      <ReadButton reading={state.phase === 'loading'} off={degraded !== undefined} onPress={show}>
        {state.phase === 'ready' || state.phase === 'expired'
          ? 'Show documents and typed detail again'
          : 'Show documents and typed detail'}
      </ReadButton>
      {state.phase === 'idle' ? (
        <p className="hint">
          Reading them is recorded by Fixora and issues short-lived links. Do not copy a link, a
          document or a number out of this application.
        </p>
      ) : null}
      {state.phase === 'loading' ? <Loading>Reading the documents.</Loading> : null}
      {state.phase === 'expired' ? (
        <p role="status">The links expired and were dropped. Show the documents again.</p>
      ) : null}
      {state.phase === 'refused' ? (
        <CredentialNotice refusal={state.refusal} reads="unsaid" />
      ) : null}
      {state.phase === 'ready' ? (
        <div data-testid="evidence-answer">
          <Told answer={state.answer}>The documents and the typed detail are shown below.</Told>
          <TypedDetail detail={state.answer.typed_detail} />
          <DocumentList evidence={state.answer.evidence} origin={settings.evidenceOrigin} />
        </div>
      ) : null}
    </div>
  );
}
