'use client';

import Link from 'next/link';
import { useState } from 'react';

import {
  NOTHING_HEARD,
  URGENT_INCIDENT,
  hear,
  incidentQueue,
  waitingText,
} from '../../lib/queues/urgent';
import type { OpsQueue } from '../../lib/queues/use-queue-data';
import { When } from '../blocks';

/** A case about an open incident says so in words; the tint only helps (G-OPS-004-10 D-1). */
export function UrgentMark() {
  return (
    <span className="chip" data-tone="stop" data-testid="urgent-mark">
      {URGENT_INCIDENT}
    </span>
  );
}

/**
 * The top of the Operations home while an incident case is open and nobody has taken it (G-OPS-004-10
 * D-5 to D-8), from the server's latest answer. The notice itself is not a live region: the line for a
 * screen reader is always on the page and changes only when a new incident appears, so reading the
 * counts again says nothing.
 */
export function IncidentNotice({ queues }: { readonly queues: readonly OpsQueue[] | undefined }) {
  const [heard, setHeard] = useState(NOTHING_HEARD);
  const queue = queues === undefined ? undefined : incidentQueue(queues);
  const next = queues === undefined ? heard : hear(heard, queue);
  if (next !== heard) setHeard(next);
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
          </div>
          <Link className="button" href={`/ops/queues/${queue.id}?assignee=unassigned`}>
            See what is waiting
          </Link>
        </section>
      )}
    </>
  );
}
