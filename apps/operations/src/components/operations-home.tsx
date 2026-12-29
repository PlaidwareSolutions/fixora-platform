'use client';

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
import { Tile } from './tile';

const SECTIONS = [
  {
    permission: CREDENTIAL_REVIEW_PERMISSION,
    href: '/ops/credentials',
    title: 'Credential review queue',
    icon: 'badge',
    note: 'Technicians and companies waiting for a check',
    testId: undefined,
  },
  {
    permission: DISPATCH_EXCEPTION_PERMISSION,
    href: '/ops/dispatch',
    title: 'Dispatch exceptions',
    icon: 'route',
    note: 'Requests that found no technician by themselves',
    testId: undefined,
  },
  {
    permission: SERVICE_EXCEPTION_PERMISSIONS,
    href: '/ops/exceptions',
    title: 'Service exceptions',
    icon: 'alert',
    note: 'Records a person must look at: needs-person records, refused completions, rejection paths, ended assignments and job failures',
    testId: 'exceptions-prompt',
  },
  {
    permission: CLAIM_READ_PERMISSION,
    href: '/ops/claims',
    title: 'Claims',
    icon: 'file',
    note: 'What a customer asks to be put right',
    testId: undefined,
  },
  {
    permission: COMPLAINT_READ_PERMISSION,
    href: '/ops/complaints',
    title: 'Complaints',
    icon: 'message',
    note: 'Problems customers reported, and complaints on a job',
    testId: undefined,
  },
  {
    permission: INCIDENT_READ_PERMISSION,
    href: '/ops/incidents',
    title: 'Incidents',
    icon: 'siren',
    note: 'Safety and damage reports',
    testId: undefined,
  },
  {
    permission: PAYMENT_STAFF_READ_PERMISSION,
    href: '/ops/payments',
    title: 'Payments',
    icon: 'wallet',
    note: 'Charges, refunds and payouts to look at',
    testId: undefined,
  },
] as const;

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
  const sections = SECTIONS.filter((section) => holdsAny(permissions, section.permission));
  return (
    <>
      <QueueOverview
        queues={holdsAny(permissions, OPS_QUEUE_PERMISSION)}
        reviews={holdsAny(permissions, DIAGNOSIS_REVIEW_PERMISSION)}
      />
      {sections.length === 0 ? null : (
        <section aria-label="Work areas">
          <div className="section-title">
            <h2>Work areas</h2>
          </div>
          <ul className="grid">
            {sections.map((section) => (
              <li key={section.href} data-testid={section.testId}>
                <Tile
                  href={section.href}
                  icon={section.icon}
                  title={section.title}
                  note={section.note}
                />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
