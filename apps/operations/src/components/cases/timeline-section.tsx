'use client';

import { MoreButton } from '@fixora/staff-shell';
import type { CaseTimeline } from '../../lib/cases/use-case-data';
import { eventLabel, producerLabel } from '../../lib/cases/timeline';
import { readableCode } from '../../lib/words';
import { shortRef } from '../review/labels';
import { CaseNotice } from './case-notice';
import { Loading, When } from '../blocks';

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
      className="card"
      aria-labelledby="timeline-title"
      data-section="timeline"
      aria-busy={read.busy || loadingMore}
    >
      <h2 id="timeline-title">Timeline</h2>
      <p className="hint">
        What Fixora recorded about the record this case is about, oldest first. For reading only.
      </p>
      {state.phase === 'loading' ? <Loading>Reading the timeline.</Loading> : null}
      {state.phase === 'failed' ? (
        <CaseNotice refusal={state.refusal} reads="unsaid" withAction={false} />
      ) : null}
      {state.phase === 'ready' ? (
        <>
          {state.stale === undefined ? null : (
            <CaseNotice refusal={state.stale} reads="unsaid" withAction={false} />
          )}
          {entries.length === 0 ? (
            <p className="nothing-yet" data-testid="timeline-empty">
              Nothing is recorded about it yet.
            </p>
          ) : (
            <ol className="timeline" data-testid="timeline">
              {entries.map((e) => (
                <li key={e.entry_id} data-entry={e.entry_id}>
                  <p>
                    <strong>{eventLabel(e.event_type)}</strong>, <When iso={e.occurred_at} />
                  </p>
                  <details className="support">
                    <summary>Details for support</summary>
                    <p className="hint fine">
                      Event from {producerLabel(e.producer)}: <code>{e.event_type}</code> version{' '}
                      {e.event_version}; event{' '}
                      <code title={e.event_id}>{shortRef(e.event_id)}</code>; about{' '}
                      {readableCode(e.subject_type)}{' '}
                      <code title={e.subject_id}>{shortRef(e.subject_id)}</code>
                    </p>
                  </details>
                </li>
              ))}
            </ol>
          )}
          {entries.length === 0 ? null : (
            // review L-7: a later page's entries are announced, politely
            <p className="help" role="status" data-testid="timeline-count">
              {entries.length === 1 ? '1 entry shown' : `${String(entries.length)} entries shown`}
              {hasMore ? '; later entries follow.' : '; that is everything on this timeline.'}
            </p>
          )}
          {moreRefusal === undefined ? null : (
            <CaseNotice refusal={moreRefusal} reads="unsaid" withAction={false} />
          )}
          <MoreButton
            more={hasMore}
            reading={loadingMore || read.busy}
            failed={moreRefusal !== undefined}
            off={read.offline}
            counted
            onMore={showMore}
          >
            {loadingMore ? 'Reading later entries' : 'Show later entries'}
          </MoreButton>
        </>
      ) : null}
    </section>
  );
}
