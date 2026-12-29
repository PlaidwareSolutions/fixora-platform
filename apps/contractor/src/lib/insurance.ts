import type { RecordInsuranceRequest, SupplyCredentialResponse } from '@fixora/api-client';

import { CODE_PATTERN } from './credentials';

/**
 * The rules of the insurance screens (FIX-CON-006), all pure. The screens manage insurance RECORDS:
 * who insures, the policy number, the dates, and the policy document. They never compare a
 * policy with a requirement: no minimum limit, required coverage type or proof standard exists
 * (OD-W3-03, pending the broker), so nothing here names or computes one, and a status is only ever
 * the server's word. The expiry date shown is the server's; the client computes no expiry state.
 */

const CONTROL = /\p{Cc}/u;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface InsuranceForm {
  readonly code: string;
  readonly carrier: string;
  readonly policyNumber: string;
  /** Calendar dates `YYYY-MM-DD`; the effective date is required, the others may be empty. */
  readonly effectiveOn: string;
  readonly issuedOn: string;
  readonly expiresOn: string;
}

export const EMPTY_INSURANCE_FORM: InsuranceForm = Object.freeze({
  code: '',
  carrier: '',
  policyNumber: '',
  effectiveOn: '',
  issuedOn: '',
  expiresOn: '',
});

export type InsuranceField =
  'code' | 'carrier' | 'policyNumber' | 'effectiveOn' | 'issuedOn' | 'expiresOn';

function validDate(value: string): boolean {
  if (!DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

/** The problems of a form, by field; an empty object means it can be sent. */
export function insuranceProblems(form: InsuranceForm): Partial<Record<InsuranceField, string>> {
  const problems: Partial<Record<InsuranceField, string>> = {};
  if (!CODE_PATTERN.test(form.code.trim())) {
    problems.code =
      'Use the code Fixora gave you: capital letters, digits and underscores, starting with a letter.';
  }
  const carrier = form.carrier.trim();
  if (carrier === '' || carrier.length > 200 || CONTROL.test(carrier)) {
    problems.carrier = 'Enter the insurance company (up to 200 characters).';
  }
  const number = form.policyNumber.trim();
  if (number === '' || number.length > 128 || CONTROL.test(number)) {
    problems.policyNumber = 'Enter the policy number (up to 128 characters).';
  }
  if (!validDate(form.effectiveOn)) problems.effectiveOn = 'Enter the date the policy starts.';
  if (form.issuedOn !== '' && !validDate(form.issuedOn)) problems.issuedOn = 'Enter a valid date.';
  if (form.expiresOn !== '' && !validDate(form.expiresOn)) {
    problems.expiresOn = 'Enter a valid date.';
  } else if (
    form.expiresOn !== '' &&
    validDate(form.effectiveOn) &&
    form.expiresOn < form.effectiveOn
  ) {
    problems.expiresOn = 'The expiry date cannot be before the start date.';
  }
  return problems;
}

const instant = (date: string): string | null => (date === '' ? null : `${date}T00:00:00.000Z`);

/** The request body of a valid form. The holder is the path, never a field. */
export function toInsuranceRecord(form: InsuranceForm): RecordInsuranceRequest {
  return {
    credential_code: form.code.trim(),
    carrier_name: form.carrier.trim(),
    policy_number: form.policyNumber.trim(),
    effective_at: `${form.effectiveOn}T00:00:00.000Z`,
    issued_at: instant(form.issuedOn),
    expires_at: instant(form.expiresOn),
  };
}

/** The company's insurance records, by the server's `kind`; nothing else is shown on the page. */
export function insuranceOf(
  credentials: readonly SupplyCredentialResponse[],
): readonly SupplyCredentialResponse[] {
  return credentials.filter((credential) => credential.kind === 'INSURANCE');
}

/** The line under the list: no coverage figure, no requirement, no promise about review. */
export const INSURANCE_NOTE =
  'Fixora has not published insurance requirements yet, so nothing here says whether a policy is enough. A record counts only when it shows Verified. Recording a policy or sending a document does not approve it.';

/** Shown when no record is on file. */
export const NO_INSURANCE = 'No insurance yet. Use Record insurance below to add your policy.';

/** The expiry line is the server's date, or says none is on record. */
export const NO_EXPIRY = 'No expiry date recorded';
