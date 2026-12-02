'use client';

import type { CaseTimeline } from '../../lib/cases/use-case-data';
import { eventLabel, producerLabel } from '../../lib/cases/timeline';
import { shortRef, when } from '../review/labels';
import { CaseNotice } from './case-notice';

/**
 * The case's unified timeline (FIX-OPSW-004 D-1 to D-4): what the server's projection holds for the
 * case's subject, oldest first. Each entry is the event's kind, its version, the domain that
 * published it, its time and its identifiers (OD-W8-06 A). It holds no control that changes
 * anything: the timeline is a projection and never enables an action (invariant 4); the actions
 * above follow the case read alone.
 */
export function TimelineSection({ timeline }: { readonly timeline: CaseTimeline }) {
  const { read, entries, hasMore, loadingMore, moreRefusal, showMore } = timeline;
  const { state } = read;
  return (
    <section
      aria-labelledby="timeline-title"
      data-section="timeline"
      aria-busy={read.busy || loadingMore}
    >
      <h2 id="timeline-title">Timeline</h2>
      <p className="hint">
        What other parts of the platform recorded about this case&apos;s subject, oldest first. For
        reading only: it changes nothing and decides nothing.
      </p>
      {state.phase === 'loading' ? <p role="status">Reading the timeline.</p> : null}
      {state.phase === 'failed' ? <CaseNotice refusal={state.refusal} withAction={false} /> : null}
      {state.phase === 'ready' ? (
        <>
          {state.stale === undefined ? null : (
            <CaseNotice refusal={state.stale} withAction={false} />
          )}
          {entries.length === 0 ? (
            <p data-testid="timeline-empty">
              Nothing is recorded about this case&apos;s subject yet.
            </p>
          ) : (
            <ol data-testid="timeline">
              {entries.map((e) => (
                <li key={e.entry_id} data-entry={e.entry_id}>
                  <p>
                    <strong>{eventLabel(e.event_type)}</strong>, {when(e.occurred_at)}, from{' '}
                    {producerLabel(e.producer)}
                  </p>
                  <p className="hint">
                    <code>{e.event_type}</code> version {e.event_version}; event{' '}
                    <code title={e.event_id}>{shortRef(e.event_id)}</code>; about{' '}
                    <code>{e.subject_type}</code>{' '}
                    <code title={e.subject_id}>{shortRef(e.subject_id)}</code>
                  </p>
                </li>
              ))}
            </ol>
          )}
          {entries.length === 0 ? null : (
            // review L-7: a later page's entries are announced, politely
            <p role="status" data-testid="timeline-count">
              {entries.length === 1 ? '1 entry shown' : `${String(entries.length)} entries shown`}
              {hasMore ? '; later entries follow.' : '; that is all the server holds.'}
            </p>
          )}
          {moreRefusal === undefined ? null : (
            <CaseNotice refusal={moreRefusal} withAction={false} />
          )}
          {hasMore ? (
            <button
              type="button"
              disabled={loadingMore || read.busy || read.offline}
              onClick={showMore}
            >
              {loadingMore ? 'Reading later entries' : 'Show later entries'}
            </button>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
