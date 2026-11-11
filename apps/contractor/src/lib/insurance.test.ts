import type { SupplyCredentialResponse } from '@fixora/api-client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  EMPTY_INSURANCE_FORM,
  INSURANCE_NOTE,
  NO_EXPIRY,
  NO_INSURANCE,
  insuranceOf,
  insuranceProblems,
  toInsuranceRecord,
} from './insurance';

const row = (over: Partial<SupplyCredentialResponse> = {}): SupplyCredentialResponse => ({
  id: '11111111-1111-4111-8111-111111111111',
  contractor_id: '22222222-2222-4222-8222-222222222222',
  technician_id: null,
  kind: 'INSURANCE',
  credential_code: 'FIXTURE_POLICY',
  status: 'SUBMITTED',
  expires_at: null,
  decision_reason_code: null,
  version: 1,
  ...over,
});

const valid = {
  code: 'FIXTURE_POLICY',
  carrier: 'Fixture Mutual',
  policyNumber: 'FX-0001',
  effectiveOn: '2026-01-01',
  issuedOn: '',
  expiresOn: '2027-01-01',
};

describe('the insurance form (FIX-CON-006)', () => {
  it('needs the code, the carrier, the policy number and the start date', () => {
    expect(Object.keys(insuranceProblems(EMPTY_INSURANCE_FORM)).sort()).toEqual([
      'carrier',
      'code',
      'effectiveOn',
      'policyNumber',
    ]);
    expect(insuranceProblems(valid)).toEqual({});
  });

  it('refuses an expiry before the start and a date that does not exist', () => {
    expect(insuranceProblems({ ...valid, expiresOn: '2025-12-31' }).expiresOn).toBeDefined();
    expect(insuranceProblems({ ...valid, effectiveOn: '2026-02-30' }).effectiveOn).toBeDefined();
  });

  it('builds a body that carries no holder, actor or organization', () => {
    const body = toInsuranceRecord(valid);
    expect(body).toEqual({
      credential_code: 'FIXTURE_POLICY',
      carrier_name: 'Fixture Mutual',
      policy_number: 'FX-0001',
      effective_at: '2026-01-01T00:00:00.000Z',
      issued_at: null,
      expires_at: '2027-01-01T00:00:00.000Z',
    });
    expect(Object.keys(body).join()).not.toMatch(/contractor|organization|actor|user|technician/);
  });

  it('lists only insurance records', () => {
    const rows = [row(), row({ id: 'x', kind: 'LICENSE' }), row({ id: 'y', kind: 'OTHER' })];
    expect(insuranceOf(rows)).toEqual([rows[0]]);
  });

  it('names no minimum, coverage type, requirement verdict or approval (OD-W3-03 is pending)', () => {
    for (const text of [INSURANCE_NOTE, NO_INSURANCE, NO_EXPIRY]) {
      expect(text).not.toMatch(/minimum|meets|sufficient|compliant|approved|\$\d|liability limit/i);
    }
  });

  it('the source text of the insurance screens (inline JSX copy included) holds no minimum, coverage, limit or verdict wording', () => {
    const root = join(import.meta.dirname, '..');
    for (const file of ['lib/insurance.ts', 'components/insurance.tsx']) {
      const text = readFileSync(join(root, file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      expect(text, file).not.toMatch(/minimum|coverage|limit|meets|sufficient|compliant|approved/i);
    }
  });
});
