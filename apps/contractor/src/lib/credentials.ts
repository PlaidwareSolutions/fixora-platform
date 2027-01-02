import type { SubmitCredentialRequest, SupplyCredentialResponse } from '@fixora/api-client';

/**
 * The rules of the credential screens (FIX-CON-005), all pure. A submission never decides anything:
 * the server records it as SUBMITTED, and only a person of Fixora can verify it. Nothing here names a
 * credential, a limit or a retention period: the list of required credentials (OD-W3-02), the
 * document limits (OD-SUP-002-01) and the retention periods (OD-W3-09) are open, and a value that
 * does not exist is never invented.
 */

/** The contract's pattern for a credential code (`SubmitCredentialRequest.credential_code`). */
export const CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
/** The contract's pattern for a license jurisdiction. */
export const JURISDICTION_PATTERN = /^[A-Z]{2}-[A-Z0-9]{1,3}$/;
const CONTROL = /\p{Cc}/u;

export interface CredentialForm {
  readonly kind: 'LICENSE' | 'OTHER';
  readonly code: string;
  readonly licenseNumber: string;
  readonly issuingAuthority: string;
  readonly jurisdiction: string;
  /** A calendar date `YYYY-MM-DD` or empty. */
  readonly issuedOn: string;
  readonly expiresOn: string;
}

export const EMPTY_FORM: CredentialForm = Object.freeze({
  kind: 'LICENSE',
  code: '',
  licenseNumber: '',
  issuingAuthority: '',
  jurisdiction: '',
  issuedOn: '',
  expiresOn: '',
});

/** What a renewal repeats of the record it renews: the company's own earlier kind and code. */
export type Renewal = Pick<CredentialForm, 'kind' | 'code'>;

/**
 * The renewal of a record. A renewal is a new credential with the same code (the server has no other
 * way), so the code goes out exactly as it is on file. Insurance is renewed on its own screen, and a
 * kind this app does not know cannot be sent by it.
 */
export function renewalOf(
  credential: Pick<SupplyCredentialResponse, 'kind' | 'credential_code'>,
): Renewal | undefined {
  const { kind, credential_code: code } = credential;
  return kind === 'LICENSE' || kind === 'OTHER' ? { kind, code } : undefined;
}

export type FormField =
  'code' | 'licenseNumber' | 'issuingAuthority' | 'jurisdiction' | 'issuedOn' | 'expiresOn';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function validDate(value: string): boolean {
  if (!DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

/** The problems of a form, by field; an empty object means it can be sent. Wording is the screen's. */
export function formProblems(form: CredentialForm): Partial<Record<FormField, string>> {
  const problems: Partial<Record<FormField, string>> = {};
  if (!CODE_PATTERN.test(form.code.trim())) {
    problems.code =
      'Use the credential code Fixora gave you: capital letters, digits and underscores, starting with a letter.';
  }
  if (form.kind === 'LICENSE') {
    const number = form.licenseNumber.trim();
    if (number === '' || number.length > 128 || CONTROL.test(number)) {
      problems.licenseNumber = 'Enter the license number (up to 128 characters).';
    }
    const authority = form.issuingAuthority.trim();
    if (authority === '' || authority.length > 200 || CONTROL.test(authority)) {
      problems.issuingAuthority = 'Enter who issued the license (up to 200 characters).';
    }
    if (!JURISDICTION_PATTERN.test(form.jurisdiction.trim())) {
      problems.jurisdiction =
        'Enter the country and the state as letters, with a hyphen between them, for example US-TX.';
    }
  }
  if (form.issuedOn !== '' && !validDate(form.issuedOn)) problems.issuedOn = 'Enter a valid date.';
  if (form.expiresOn !== '' && !validDate(form.expiresOn)) {
    problems.expiresOn = 'Enter a valid date.';
  } else if (
    form.issuedOn !== '' &&
    form.expiresOn !== '' &&
    validDate(form.issuedOn) &&
    form.expiresOn < form.issuedOn
  ) {
    problems.expiresOn = 'The expiry date cannot be before the issue date.';
  }
  return problems;
}

const instant = (date: string): string | null => (date === '' ? null : `${date}T00:00:00.000Z`);

/** The request body of a valid form. The holder is the path, never a field. */
export function toSubmission(form: CredentialForm): SubmitCredentialRequest {
  const base = {
    credential_code: form.code.trim(),
    kind: form.kind,
    issued_at: instant(form.issuedOn),
    expires_at: instant(form.expiresOn),
  };
  if (form.kind !== 'LICENSE') return base;
  return {
    ...base,
    license: {
      license_number: form.licenseNumber.trim(),
      issuing_authority: form.issuingAuthority.trim(),
      jurisdiction: form.jurisdiction.trim(),
    },
  };
}

/**
 * The reason code a person is shown: only for a rejected credential, and only the code (the
 * response carries no free text; its vocabulary is not an enum, so no wording is made up for it).
 */
export function rejectionCodeOf(credential: SupplyCredentialResponse): string | undefined {
  if (credential.status !== 'REJECTED') return undefined;
  const code = credential.decision_reason_code;
  return code === null || code === '' ? undefined : code;
}

/** What a failed upload step means to the person. The server's message text is never read. */
export type UploadProblem =
  /** The limits or the store are not set up yet: calm, the credential record stays. */
  | 'not_available'
  | 'file_not_accepted'
  | 'slots_full'
  | 'not_stored'
  | 'try_again'
  /** A photo the phone's own details could not be taken out of: it was not sent. */
  | 'not_clean';

const BY_CODE: Readonly<Record<string, UploadProblem>> = Object.freeze({
  SUPPLY_EVIDENCE_LIMITS_NOT_SET: 'not_available',
  SUPPLY_STORAGE_UNAVAILABLE: 'not_available',
  SUPPLY_EVIDENCE_LIMIT_EXCEEDED: 'file_not_accepted',
  SUPPLY_EVIDENCE_SLOTS_FULL: 'slots_full',
  SUPPLY_EVIDENCE_NOT_UPLOADED: 'not_stored',
  SUPPLY_EVIDENCE_MISMATCH: 'not_stored',
  SUPPLY_EVIDENCE_NOT_PENDING: 'try_again',
  SUPPLY_EVIDENCE_NOT_FOUND: 'try_again',
});

/** The problem named by an API error code; undefined for a code this build does not know. */
export function uploadProblemOf(code: string): UploadProblem | undefined {
  return Object.hasOwn(BY_CODE, code) ? BY_CODE[code] : undefined;
}

export const UPLOAD_PROBLEM_COPY: Readonly<Record<UploadProblem, string>> = Object.freeze({
  not_available:
    'Document upload is not available yet. The details are recorded; you can add the document later.',
  file_not_accepted: 'That file cannot be accepted. Choose a different file.',
  not_clean:
    'We could not take the place, time and phone details out of this photo, so it was not sent. Choose another photo, or save this one as a JPEG or PDF and try again.',
  slots_full: 'This credential already has the most documents it can hold.',
  not_stored: 'The document did not arrive intact. Choose the file and try again.',
  try_again: 'That upload could not be completed. Choose the file and try again.',
});

/** An upload without a clear answer: Fixora may hold the document already. */
export const UPLOAD_UNCONFIRMED =
  'We could not confirm whether Fixora received this document. Check your connection, then try again with the same document before you choose another one.';

/** The line under the list: no promise about who reviews or when (OD-W3-11 is partial). */
export const REVIEW_NOTE =
  'Fixora reviews what you send. A credential counts only when it shows Verified; sending it does not approve it.';

/** Shown when no document upload is composed (no storage origin): the credential record still works. */
export const UPLOAD_OFF_NOTE = UPLOAD_PROBLEM_COPY.not_available;

/** The code field's hint: no list of required credentials has been published, so none is shown. */
export const CODE_HINT =
  'Use the code Fixora gave you. If you have none, ask Fixora support. The list of required credentials has not been published yet, and a credential with any other code does not count toward a requirement.';
