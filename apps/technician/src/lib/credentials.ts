import type { ApiClient, ApiResult } from '@fixora/api-client';

/**
 * The technician's own credential status (FIX-TECH-014). One server read per technician record
 * (`getMyCredentialStatus`) states, in one READ COMMITTED transaction, the account status, the credentials the
 * technician holds and Fixora's eligibility answer. This module copies what the screens use and maps
 * server states to words; it decides nothing. It compares no dates and computes no window: whether a
 * credential is expired, whether the profile is suspended or blocked, and whether the person can take
 * work are the server's statements (plan D-4 to D-6).
 *
 * OD-W5-13 (decided option A, placeholder in force): alerts only on the server-held expired,
 * suspended and blocked states; no lead-time warning. The server's `EXPIRING` state (OD-SUP-004-01's
 * window) is therefore shown exactly as `VERIFIED`, with no alert (plan D-5).
 */
export const CREDENTIAL_OPERATIONS = Object.freeze(['getMyCredentialStatus'] as const);

type Reader = Pick<ApiClient, 'call'>;

export interface CredentialView {
  readonly id: string;
  readonly kind: string;
  readonly code: string;
  readonly status: string;
  readonly expiresAt: string | null;
  readonly reasonCode: string | null;
}

export interface CredentialStatusView {
  readonly technicianId: string;
  readonly technicianStatus: string;
  readonly credentials: readonly CredentialView[];
  readonly eligible: boolean;
  readonly reasons: readonly string[];
}

export async function loadCredentialStatus(
  api: Reader,
  technicianId: string,
  correlationId: string,
): Promise<ApiResult<CredentialStatusView>> {
  const answer = await api.call('getMyCredentialStatus', {
    params: { technicianId },
    correlationId,
  });
  if (!answer.ok) return answer;
  const { data } = answer;
  return {
    ...answer,
    data: Object.freeze({
      technicianId: data.technician_id,
      technicianStatus: data.technician_status,
      credentials: Object.freeze(
        data.credentials.map((c) =>
          Object.freeze({
            id: c.id,
            kind: c.kind,
            code: c.credential_code,
            status: c.status,
            expiresAt: c.expires_at,
            reasonCode: c.decision_reason_code,
          }),
        ),
      ),
      eligible: data.eligibility.eligible,
      reasons: Object.freeze([...data.eligibility.reason_codes]),
    }),
  };
}

export type CredentialAlert =
  | { readonly kind: 'suspended' }
  | { readonly kind: 'blocked' }
  | { readonly kind: 'expired'; readonly credential: CredentialView };

/**
 * The alerts of one answer (plan D-4), each a server state named as it is: the account status
 * `SUSPENDED`, the eligibility reason `ELIGIBILITY_BLOCKED`, and every credential whose status is
 * `EXPIRED`. Nothing else raises an alert; no date is read.
 */
export function alertsOf(view: CredentialStatusView): readonly CredentialAlert[] {
  const alerts: CredentialAlert[] = [];
  if (view.technicianStatus === 'SUSPENDED') alerts.push({ kind: 'suspended' });
  if (view.reasons.includes('ELIGIBILITY_BLOCKED')) alerts.push({ kind: 'blocked' });
  for (const credential of view.credentials) {
    if (credential.status === 'EXPIRED') alerts.push({ kind: 'expired', credential });
  }
  return Object.freeze(alerts);
}

const KIND_WORDS: Readonly<Record<string, string>> = Object.freeze({
  LICENSE: 'Licence',
  INSURANCE: 'Insurance',
  OTHER: 'Credential',
});

/** The plain word for a credential kind; an unknown kind is "Credential". */
export function kindWord(kind: string): string {
  return Object.prototype.hasOwnProperty.call(KIND_WORDS, kind)
    ? (KIND_WORDS[kind] ?? 'Credential')
    : 'Credential';
}

export interface CredentialStatusCopy {
  readonly heading: string;
  readonly tone: 'ready' | 'progress' | 'blocked';
}

/**
 * The words for each credential status the server reports. `EXPIRING` reads exactly as `VERIFIED`
 * while OD-W5-13 gives no lead-time warning (plan D-5): change it here, and only here, once it does.
 */
export const CREDENTIAL_STATUS_COPY: Readonly<Record<string, CredentialStatusCopy>> = Object.freeze(
  {
    SUBMITTED: { heading: 'Waiting for review', tone: 'progress' },
    VERIFYING: { heading: 'Being checked', tone: 'progress' },
    VERIFIED: { heading: 'Verified', tone: 'ready' },
    EXPIRING: { heading: 'Verified', tone: 'ready' },
    REJECTED: { heading: 'Not accepted', tone: 'blocked' },
    EXPIRED: { heading: 'Expired', tone: 'blocked' },
  },
);

const UNKNOWN_STATUS: CredentialStatusCopy = Object.freeze({
  heading: 'Status not recognised',
  tone: 'blocked',
});

export function credentialStatusCopy(status: string): CredentialStatusCopy {
  return Object.prototype.hasOwnProperty.call(CREDENTIAL_STATUS_COPY, status)
    ? (CREDENTIAL_STATUS_COPY[status] ?? UNKNOWN_STATUS)
    : UNKNOWN_STATUS;
}

/** Each eligibility reason the server can give, in plain words (the server's closed list). */
export const REASON_WORDS: Readonly<Record<string, string>> = Object.freeze({
  TECHNICIAN_NOT_ACTIVE: 'Your profile is not active.',
  CREDENTIAL_NOT_CURRENT:
    'A credential Fixora needs is missing, not yet verified, or no longer current. This can be one of yours or one your company holds.',
  SKILL_MISSING: 'A skill Fixora needs is not on your profile.',
  ELIGIBILITY_BLOCKED: 'Fixora has placed a block on your profile.',
  BLOCK_STATE_UNKNOWN: 'Fixora could not confirm that your profile is free of blocks.',
  OUTSIDE_SERVICE_AREA: 'Your service area is outside the areas Fixora serves.',
  SERVICE_AREA_UNKNOWN: 'Fixora could not confirm your service area.',
  NO_ACTIVE_REQUIREMENTS: 'Fixora has not set up what a technician needs to take work yet.',
});

/** Whether the app has words for this reason (an unknown one is shown with its code, plan D-6). */
export function isKnownReason(code: string): boolean {
  return Object.prototype.hasOwnProperty.call(REASON_WORDS, code);
}

/** The words for a reason; an unknown reason is said to be unknown, never dropped. */
export function reasonWords(code: string): string {
  return Object.prototype.hasOwnProperty.call(REASON_WORDS, code)
    ? (REASON_WORDS[code] ?? '')
    : 'A reason this app does not recognise.';
}
