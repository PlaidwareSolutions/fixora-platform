'use client';

import Link from 'next/link';

import {
  CLAIM_READ_PERMISSION,
  COMPLAINT_READ_PERMISSION,
  INCIDENT_READ_PERMISSION,
  CREDENTIAL_REVIEW_PERMISSION,
  DIAGNOSIS_REVIEW_PERMISSION,
  DISPATCH_EXCEPTION_PERMISSION,
  OPS_QUEUE_PERMISSION,
  PAYMENT_STAFF_READ_PERMISSION,
  SERVICE_EXCEPTION_PERMISSIONS,
  holdsAny,
} from '../lib/access';
import { useShell } from '../lib/shell-context';
import { QueueOverview } from './queues/queue-overview';

/**
 * The Operations home's content (founder round 32): the gate admits a holder of either surface's key,
 * so the home links only the queues the server's permission list allows and names no other
 * (presentation only, ADR-0012 R19; each route still authorises its own call). The text is a
 * placeholder marked not for release.
 *
 * FIX-OPSW-002 D-3: a holder of `ops-queue.read` also sees "My cases" and the queue table, and the AI
 * review link carries the count the server returned; every count is the server's latest answer.
 *
 * FIX-OPSW-011 Part 2 D-12: a holder of a service-exception key is prompted to look at those lists.
 * The home reads none of them (every page read is audited), so it states no count.
 */
export function OperationsHome() {
  const { permissions = [] } = useShell();
  return (
    <>
      <h1>Operations</h1>
      <QueueOverview
        queues={holdsAny(permissions, OPS_QUEUE_PERMISSION)}
        reviews={holdsAny(permissions, DIAGNOSIS_REVIEW_PERMISSION)}
      />
      {holdsAny(permissions, CREDENTIAL_REVIEW_PERMISSION) ? (
        <p>
          <Link href="/ops/credentials">Credential review queue</Link>
        </p>
      ) : null}
      {holdsAny(permissions, DISPATCH_EXCEPTION_PERMISSION) ? (
        <p>
          <Link href="/ops/dispatch">Dispatch exceptions</Link>
        </p>
      ) : null}
      {holdsAny(permissions, SERVICE_EXCEPTION_PERMISSIONS) ? (
        <p data-testid="exceptions-prompt">
          <Link href="/ops/exceptions">Service exceptions</Link>: records the server says a person
          must look at (needs-person records, refused completions, rejection paths awaiting
          confirmation, work orders whose assignment ended, job failures).
        </p>
      ) : null}
      {holdsAny(permissions, CLAIM_READ_PERMISSION) ? (
        <p>
          <Link href="/ops/claims">Claims</Link>
        </p>
      ) : null}
      {holdsAny(permissions, COMPLAINT_READ_PERMISSION) ? (
        <p>
          <Link href="/ops/complaints">Complaints</Link>
        </p>
      ) : null}
      {holdsAny(permissions, INCIDENT_READ_PERMISSION) ? (
        <p>
          <Link href="/ops/incidents">Incidents</Link>
        </p>
      ) : null}
      {holdsAny(permissions, PAYMENT_STAFF_READ_PERMISSION) ? (
        <p>
          <Link href="/ops/payments">Payments</Link>
        </p>
      ) : null}
    </>
  );
}
