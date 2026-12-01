'use client';

import Link from 'next/link';

import {
  CREDENTIAL_REVIEW_PERMISSION,
  DIAGNOSIS_REVIEW_PERMISSION,
  DISPATCH_EXCEPTION_PERMISSION,
  OPS_QUEUE_PERMISSION,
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
      <p>Case pages are not available yet. (Placeholder text, not for release.)</p>
    </>
  );
}
