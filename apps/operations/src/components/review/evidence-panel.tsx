'use client';

import type { DiagnosticEvidenceResponse } from '@fixora/api-client';
import { useEffect, useState } from 'react';

import { useServices } from '../../lib/app-context';
import type { Refusal } from '../../lib/review/refusals';
import { type ReviewDeps, readEvidence } from '../../lib/review/review-api';
import { useShell } from '../../lib/shell-context';
import { ReviewNotice } from './review-notice';
import { Loading } from '../blocks';

/**
 * The evidence of one case (FIX-OPSW-005 D9). Read on a click only: every read is audited by the
 * server and issues short-lived signed links for private media. The links live in this component's
 * state, are shown inline only when the deployment names the storage origin (the CSP then allows it),
 * and are dropped when they expire and when the reviewer leaves. They are never written to the
 * address, a log, a report or browser storage, and `read_url` appears in no other file.
 */

type Evidence = DiagnosticEvidenceResponse['assets'];

type State =
  | { readonly phase: 'idle' }
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly assets: Evidence }
  | { readonly phase: 'expired' }
  | { readonly phase: 'refused'; readonly refusal: Refusal };

/** setTimeout cannot take more than a signed 32-bit number of milliseconds. */
const MAX_TIMER_MS = 2_147_483_647;

function Media({ asset, index }: { readonly asset: Evidence[number]; readonly index: number }) {
  const label = `Evidence item ${String(index + 1)} (${asset.content_type})`;
  if (asset.content_type.startsWith('image/')) {
    // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed link cannot go through the image optimiser
    return <img src={asset.read_url} alt={label} referrerPolicy="no-referrer" className="media" />;
  }
  if (asset.content_type.startsWith('video/')) {
    return (
      <video
        src={asset.read_url}
        controls
        preload="metadata"
        aria-label={label}
        className="media"
      />
    );
  }
  if (asset.content_type.startsWith('audio/')) {
    return <audio src={asset.read_url} controls preload="metadata" aria-label={label} />;
  }
  return <span>{label}: this type cannot be shown here.</span>;
}

/** The verified items of one read. Media elements only when the storage origin is set (the CSP then allows them). */
/** Whether a link points at the one origin the content security policy allows (minor 6). */
export function pointsAt(origin: string | undefined, link: string): boolean {
  if (origin === undefined) return false;
  try {
    return new URL(link).origin === origin;
  } catch {
    return false;
  }
}

export function EvidenceList({
  assets,
  origin,
}: {
  readonly assets: Evidence;
  /** The configured evidence origin; a link elsewhere is listed by type and never rendered. */
  readonly origin: string | undefined;
}) {
  const inline = (asset: Evidence[number]): boolean => pointsAt(origin, asset.read_url);
  return (
    <div data-testid="evidence-list">
      <p role="status">
        {assets.length === 0
          ? 'No verified media is available for this case.'
          : `${String(assets.length)} verified item(s).`}
      </p>
      {assets.length > 0 && !assets.every(inline) ? (
        <p className="notice">
          {origin === undefined
            ? 'Media cannot be shown here: the storage origin is not set for this deployment (hand-off H-11). The types are listed below.'
            : 'Some links do not point at the configured evidence origin, so they were not shown. The types are listed below.'}
        </p>
      ) : null}
      <ul className="media-list">
        {assets.map((asset, index) => (
          <li key={asset.asset_id}>
            {inline(asset) ? (
              <Media asset={asset} index={index} />
            ) : (
              <span>{`Evidence item ${String(index + 1)} (${asset.content_type})`}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function EvidencePanel({
  caseId,
  deps,
  onBlock,
}: {
  readonly caseId: string;
  readonly deps: ReviewDeps;
  readonly onBlock: (refusal: Refusal) => void;
}) {
  const { settings } = useServices();
  const { degraded } = useShell();
  const [state, setState] = useState<State>({ phase: 'idle' });

  // links are dropped at the earliest expiry the server named
  useEffect(() => {
    if (state.phase !== 'ready' || state.assets.length === 0) return;
    const earliest = Math.min(...state.assets.map((asset) => Date.parse(asset.expires_at)));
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
    void readEvidence(deps, caseId).then((result) => {
      if (result.ok) {
        setState({ phase: 'ready', assets: result.data.assets });
        return;
      }
      // the page says it once for all its parts
      if (result.refusal.id === 'not_under_review') {
        onBlock(result.refusal);
        return;
      }
      if (result.refusal.effect === 'second_factor') onBlock(result.refusal);
      setState({ phase: 'refused', refusal: result.refusal });
    });
  };

  return (
    <section className="card" aria-labelledby="evidence-title" data-section="evidence">
      <h2 id="evidence-title">Evidence</h2>
      <p className="help">
        Fixora records who opens the evidence. Its links stop working after a short time. Do not
        copy a link, a file or a transcript out of this application.
      </p>
      <button
        type="button"
        className="secondary"
        disabled={degraded !== undefined || state.phase === 'loading'}
        onClick={show}
      >
        {state.phase === 'ready' || state.phase === 'expired'
          ? 'Show evidence again'
          : 'Show evidence'}
      </button>
      {state.phase === 'loading' ? <Loading>Reading the evidence.</Loading> : null}
      {state.phase === 'expired' ? (
        <p role="status">The links expired and were dropped. Show the evidence again.</p>
      ) : null}
      {state.phase === 'refused' ? <ReviewNotice refusal={state.refusal} reads="unsaid" /> : null}
      {state.phase === 'ready' ? (
        <EvidenceList assets={state.assets} origin={settings.evidenceOrigin} />
      ) : null}
    </section>
  );
}
