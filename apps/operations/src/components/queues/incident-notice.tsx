'use client';

import Link from 'next/link';
import { useState } from 'react';

import {
  NOTHING_HEARD,
  URGENT_INCIDENT,
  INCIDENT_QUEUE_KEY,
  hear,
  incidentQueue,
  incidentsCounted,
  waitingText,
} from '../../lib/queues/urgent';
import type { QueueRefusal } from '../../lib/queues/refusals';
import type { OpsQueue } from '../../lib/queues/use-queue-data';
import type { Loaded } from '../../lib/use-read';
import { whenText } from '../../lib/words';
import { When } from '../blocks';

/** A case about an open incident says so in words; the tint only helps (G-OPS-004-10 D-1, D-11). */
export function UrgentMark() {
  return (
    <span className="chip" data-tone="stop" data-testid="urgent-mark">
      {URGENT_INCIDENT}
    </span>
  );
}

/**
 * The top of the Operations home while an incident case is open and nobody has taken it (G-OPS-004-10
 * D-5 to D-10), from the server's latest answer. The notice itself is not a live region: the line for a
 * screen reader is always on the page and changes only when a new incident appears, so reading the
 * counts again says nothing. After a failed read the notice stays and says how old it is; when nothing
 * is known the page says that, never that there is none.
 */
export function IncidentNotice({
  state,
  readAt,
}: {
  readonly state: Loaded<readonly OpsQueue[], QueueRefusal>;
  readonly readAt?: string | undefined;
}) {
  const [heard, setHeard] = useState(NOTHING_HEARD);
  const queues = state.phase === 'ready' ? state.data : undefined;
  const counted = queues !== undefined && incidentsCounted(queues);
  const queue = queues === undefined ? undefined : incidentQueue(queues);
  // an answer that does not count says nothing, so it neither speaks nor clears what was said
  const next = counted || queue !== undefined ? hear(heard, queue) : heard;
  if (next !== heard) setHeard(next);
  // a failed re-read with no incident known: one may have come since. A known one shows its age instead
  const missed = state.phase === 'ready' && state.stale !== undefined && queue === undefined;
  const unchecked = state.phase === 'failed' || (queues !== undefined && !counted) || missed;
  const safety = queues?.find((q) => q.queue_key === INCIDENT_QUEUE_KEY);
  return (
    <>
      <p className="heard-only" role="alert" data-testid="incident-spoken">
        {next.spoken}
      </p>
      {queue === undefined ? null : (
        <section
          className="card urgent"
          aria-labelledby="incident-notice-title"
          data-section="incident-notice"
        >
          <span className="icon-chip" data-icon="siren" aria-hidden="true" />
          <div>
            <h2 id="incident-notice-title">{URGENT_INCIDENT}</h2>
            <p data-testid="incident-waiting">
              {waitingText(queue.untaken_incident_count)}
              {queue.newest_untaken_incident_opened_at === null ? null : (
                <>
                  {' '}
                  The newest was opened <When iso={queue.newest_untaken_incident_opened_at} />.
                </>
              )}
            </p>
            {state.phase === 'ready' && state.stale !== undefined && readAt !== undefined ? (
              <p data-testid="incident-age">
                This was read {whenText(readAt, true)}. It could not be read again since.
              </p>
            ) : null}
          </div>
          <Link className="button" href={`/ops/queues/${queue.id}?assignee=unassigned`}>
            See what is waiting
          </Link>
        </section>
      )}
      {unchecked ? (
        <p className="notice" data-testid="incidents-unchecked">
          Fixora could not check for open incidents. There may be one that is not shown here.
          {safety === undefined ? null : (
            <>
              {' '}
              <Link href={`/ops/queues/${safety.id}`}>Look in the Safety queue</Link>
            </>
          )}
        </p>
      ) : null}
    </>
  );
}

/**
 * How old the counts are (D-7). The promise about new incidents stands only while it is kept: the last
 * read succeeded, it counted incidents, and the page reads again by itself.
 */
export function LastRead({
  state,
  readAt,
  offline,
}: {
  readonly state: Loaded<readonly OpsQueue[], QueueRefusal>;
  readonly readAt: string | undefined;
  readonly offline: boolean;
}) {
  if (state.phase !== 'ready' || readAt === undefined) return null;
  const kept = state.stale === undefined && !offline && incidentsCounted(state.data);
  return (
    <p className="row-note" data-testid="last-read">
      Last read {whenText(readAt, true)}.
      {kept ? ' New incidents appear here within about a minute while this page is in view.' : null}
    </p>
  );
}
