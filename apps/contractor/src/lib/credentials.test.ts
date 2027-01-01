import type { SupplyCredentialResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  EMPTY_FORM,
  REVIEW_NOTE,
  UPLOAD_PROBLEM_COPY,
  formProblems,
  rejectionCodeOf,
  toSubmission,
  uploadProblemOf,
} from './credentials';

const row = (over: Partial<SupplyCredentialResponse> = {}): SupplyCredentialResponse => ({
  id: '11111111-1111-4111-8111-111111111111',
  contractor_id: '22222222-2222-4222-8222-222222222222',
  technician_id: null,
  kind: 'OTHER',
  credential_code: 'FIXTURE_CODE',
  status: 'SUBMITTED',
  expires_at: null,
  decision_reason_code: null,
  version: 1,
  ...over,
});

describe('rejectionCodeOf (AC-02)', () => {
  it('shows the reason code of a rejected credential and nothing more', () => {
    expect(
      rejectionCodeOf(row({ status: 'REJECTED', decision_reason_code: 'DOCUMENT_UNREADABLE' })),
    ).toBe('DOCUMENT_UNREADABLE');
  });
  it('shows no code for a credential that is not rejected, whatever the field holds', () => {
    for (const status of ['SUBMITTED', 'VERIFYING', 'VERIFIED', 'EXPIRING', 'EXPIRED'] as const) {
      expect(rejectionCodeOf(row({ status, decision_reason_code: 'STALE_CODE' }))).toBeUndefined();
    }
  });
  it('shows nothing when a rejected credential has no code', () => {
    expect(rejectionCodeOf(row({ status: 'REJECTED' }))).toBeUndefined();
  });
});

describe('formProblems and toSubmission', () => {
  const license = {
    ...EMPTY_FORM,
    kind: 'LICENSE' as const,
    code: 'FIXTURE_LICENCE',
    licenseNumber: 'N-1',
    issuingAuthority: 'Fixture board',
    jurisdiction: 'XX-YY',
  };
  it('accepts a complete license and builds the contract body without a holder', () => {
    expect(formProblems(license)).toEqual({});
    expect(toSubmission({ ...license, expiresOn: '2031-02-03' })).toEqual({
      credential_code: 'FIXTURE_LICENCE',
      kind: 'LICENSE',
      issued_at: null,
      expires_at: '2031-02-03T00:00:00.000Z',
      license: { license_number: 'N-1', issuing_authority: 'Fixture board', jurisdiction: 'XX-YY' },
    });
  });
  it('takes the country and state in small letters and sends them as capitals', () => {
    const typed = { ...license, jurisdiction: ' us-tx ' };
    expect(formProblems(typed)).toEqual({});
    expect(toSubmission(typed)).toMatchObject({ license: { jurisdiction: 'US-TX' } });
    for (const jurisdiction of ['', 'texas', 'us tx', 'u-tx', 'us-texas']) {
      expect(formProblems({ ...license, jurisdiction }).jurisdiction, jurisdiction).toBeDefined();
    }
  });
  it('asks for the license detail only for a license', () => {
    expect(Object.keys(formProblems({ ...EMPTY_FORM, code: 'FIXTURE_X' })).sort()).toEqual([
      'issuingAuthority',
      'jurisdiction',
      'licenseNumber',
    ]);
    expect(formProblems({ ...EMPTY_FORM, kind: 'OTHER', code: 'FIXTURE_X' })).toEqual({});
    expect(toSubmission({ ...EMPTY_FORM, kind: 'OTHER', code: 'FIXTURE_X' })).not.toHaveProperty(
      'license',
    );
  });
  it('refuses a code outside the contract pattern and impossible or reversed dates', () => {
    for (const code of ['', 'lower', '1ABC', 'HAS SPACE', 'A'.repeat(65)]) {
      expect(formProblems({ ...license, code }).code, code).toBeDefined();
    }
    expect(formProblems({ ...license, issuedOn: '2031-02-30' }).issuedOn).toBeDefined();
    expect(
      formProblems({ ...license, issuedOn: '2031-02-03', expiresOn: '2030-01-01' }).expiresOn,
    ).toBeDefined();
  });
});

describe('upload problems (D-7)', () => {
  it('maps the not-set-up codes to the calm "not available yet" and unknown codes to nothing', () => {
    expect(uploadProblemOf('SUPPLY_EVIDENCE_LIMITS_NOT_SET')).toBe('not_available');
    expect(uploadProblemOf('SUPPLY_STORAGE_UNAVAILABLE')).toBe('not_available');
    expect(uploadProblemOf('SOMETHING_ELSE')).toBeUndefined();
    expect(uploadProblemOf('toString')).toBeUndefined();
  });
  it('never calls an upload or a submission approval in its copy', () => {
    const text = [...Object.values(UPLOAD_PROBLEM_COPY), REVIEW_NOTE].join(' ');
    expect(text).not.toMatch(/\bapproved\b/i);
  });
});
