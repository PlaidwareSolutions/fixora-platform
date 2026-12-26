'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';

import { StateView } from '@fixora/staff-shell';

import {
  CLAIM_READ_PERMISSION,
  COMPLAINT_READ_PERMISSION,
  INCIDENT_READ_PERMISSION,
  CREDENTIAL_REVIEW_PERMISSION,
  DIAGNOSIS_REVIEW_PERMISSION,
  DISPATCH_EXCEPTION_PERMISSION,
  type EntryPermission,
  OPS_CASE_READ_PERMISSION,
  OPS_QUEUE_PERMISSION,
  PAYMENT_STAFF_READ_PERMISSION,
  SERVICE_EXCEPTION_PERMISSIONS,
  holdsAny,
} from '../lib/access';
import { useShell } from '../lib/shell-context';

/** The words of a page the person's list does not allow; they name no surface. */
export const PAGE_REFUSED = Object.freeze({
  title: 'You do not have access to this page',
  body: 'Your account cannot use this page. If you should have access, contact your administrator.',
});

/**
 * The page gate (founder round 32): the shell admits a person who holds either surface's key, so each
 * surface's pages check their own key before their screen mounts. Without it the refusal state is
 * shown and the screen is not rendered, so none of its reads is sent. Presentation only (ADR-0012
 * R19): every route still authorises its own call.
 */
export function RequirePermission({
  permission,
  children,
}: {
  readonly permission: EntryPermission;
  readonly children: ReactNode;
}) {
  const { permissions } = useShell();
  if (!holdsAny(permissions ?? [], permission)) {
    return (
      <>
        <StateView state="forbidden" override={PAGE_REFUSED} />
        <p className="way-on">
          <Link href="/ops">Back to the Operations home</Link>
        </p>
      </>
    );
  }
  return <>{children}</>;
}

/** The AI review pages' gate: `diagnostic.review.read`. */
export function DiagnosisReviewOnly({ children }: { readonly children: ReactNode }) {
  return <RequirePermission permission={DIAGNOSIS_REVIEW_PERMISSION}>{children}</RequirePermission>;
}

/** The credential review pages' gate: `credential.review.read`. */
export function CredentialReviewOnly({ children }: { readonly children: ReactNode }) {
  return (
    <RequirePermission permission={CREDENTIAL_REVIEW_PERMISSION}>{children}</RequirePermission>
  );
}

/** The dispatch exception pages' gate: `dispatch.exception.read` (FIX-OPSW-006 D-1). */
export function DispatchExceptionsOnly({ children }: { readonly children: ReactNode }) {
  return (
    <RequirePermission permission={DISPATCH_EXCEPTION_PERMISSION}>{children}</RequirePermission>
  );
}

/** The Operations queue pages' gate: `ops-queue.read` (FIX-OPSW-002 D-8). */
export function QueuesOnly({ children }: { readonly children: ReactNode }) {
  return <RequirePermission permission={OPS_QUEUE_PERMISSION}>{children}</RequirePermission>;
}

/** The case workspace's gate: `ops-case.read` (FIX-OPSW-010 D-1). */
export function CasesOnly({ children }: { readonly children: ReactNode }) {
  return <RequirePermission permission={OPS_CASE_READ_PERMISSION}>{children}</RequirePermission>;
}

/** The service-exception lists' gate: `work-order.staff-read` or `job-failure.read` (FIX-OPSW-011 D-9). */
export function ServiceExceptionsOnly({ children }: { readonly children: ReactNode }) {
  return (
    <RequirePermission permission={SERVICE_EXCEPTION_PERMISSIONS}>{children}</RequirePermission>
  );
}

/** The claim pages' gate: `risk.claim.read` (FIX-OPSW-009 D-1). */
export function ClaimsOnly({ children }: { readonly children: ReactNode }) {
  return <RequirePermission permission={CLAIM_READ_PERMISSION}>{children}</RequirePermission>;
}

/** The complaint pages' gate: `risk.complaint.read` (FIX-OPSW-009 Part 2 D-13). */
export function ComplaintsOnly({ children }: { readonly children: ReactNode }) {
  return <RequirePermission permission={COMPLAINT_READ_PERMISSION}>{children}</RequirePermission>;
}

/** The incident pages' gate: `risk.incident.read` (FIX-OPSW-009 Part 2 D-13). */
export function IncidentsOnly({ children }: { readonly children: ReactNode }) {
  return <RequirePermission permission={INCIDENT_READ_PERMISSION}>{children}</RequirePermission>;
}

/** The payment and payout pages' gate: `payment.staff-read` (FIX-OPSW-008 D-1). */
export function PaymentsOnly({ children }: { readonly children: ReactNode }) {
  return (
    <RequirePermission permission={PAYMENT_STAFF_READ_PERMISSION}>{children}</RequirePermission>
  );
}
