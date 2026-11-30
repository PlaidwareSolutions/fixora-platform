import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  type TechnicianStatus,
  backgroundCheckOffered,
  credentialOffer,
  evidenceOffered,
  technicianOffer,
} from './offer';

/**
 * The offers (FIX-OPSW-007 D-4) and the contract test that holds them to the published transition
 * table of Marketplace Supply. The table is read as text (a client holds no domain code); a row added,
 * removed or moved there fails here until the offer is changed with it.
 */
const ROOT = join(import.meta.dirname, '..', '..', '..', '..', '..');
const TABLE = readFileSync(
  join(ROOT, 'domains', 'marketplace-supply', 'src', 'domain', 'state-machines', 'transitions.ts'),
  'utf8',
);

const rows = (kind: 'technicianRow' | 'credentialRow'): [string, string][] =>
  [...TABLE.matchAll(new RegExp(`${kind}\\('([A-Z_]+)', '([a-zA-Z]+)', '[A-Z_]+'\\)`, 'g'))].map(
    (m) => [m[1] ?? '', m[2] ?? ''],
  );

/** The staff operations of the table and the offer that stands for each. */
const STAFF_TECHNICIAN_OPERATION: Record<string, string> = {
  confirmIdentity: 'step:identity',
  confirmDocuments: 'step:documents',
  confirmPaymentReadiness: 'payment_readiness',
  completeTraining: 'step:training',
  passSandboxTest: 'step:sandbox',
  approveTechnician: 'approve',
  rejectTechnician: 'reject',
  activateTechnician: 'activate',
  suspendTechnician: 'suspend',
};

const STATUSES: TechnicianStatus[] = [
  'INVITED',
  'PROFILE_STARTED',
  'IDENTITY_PENDING',
  'DOCUMENTS_PENDING',
  'PAYMENT_PENDING',
  'TRAINING_PENDING',
  'SANDBOX_TEST',
  'REVIEW',
  'APPROVED',
  'ACTIVE',
  'REJECTED',
  'SUSPENDED',
  'INACTIVE',
];

const named = (status: TechnicianStatus): string[] =>
  technicianOffer(status).map((action) =>
    action.kind === 'step' ? `step:${action.step}` : action.kind,
  );

describe('the offers equal the published transition table (D-4)', () => {
  it('reads the table it is meant to compare against', () => {
    expect(rows('technicianRow').length).toBeGreaterThan(10);
    expect(rows('credentialRow').length).toBe(5);
  });

  it('every technician status offers exactly the staff operations its table rows allow', () => {
    for (const status of STATUSES) {
      const expected = rows('technicianRow')
        .filter(([from, operation]) => from === status && operation in STAFF_TECHNICIAN_OPERATION)
        .map(([, operation]) => STAFF_TECHNICIAN_OPERATION[operation]);
      expect(named(status).sort(), status).toEqual(expected.sort());
    }
  });

  it('every credential status offers exactly the staff decisions its table rows allow', () => {
    const staff: Record<string, string> = {
      startVerification: 'start_verification',
      verifyCredential: 'verify',
      rejectCredential: 'reject',
    };
    for (const status of [
      'SUBMITTED',
      'VERIFYING',
      'VERIFIED',
      'REJECTED',
      'EXPIRING',
      'EXPIRED',
    ] as const) {
      const expected = rows('credentialRow')
        .filter(([from, operation]) => from === status && operation in staff)
        .map(([, operation]) => staff[operation]);
      expect([...credentialOffer(status)].sort(), status).toEqual(expected.sort());
    }
  });
});

describe('what each status offers (AC-1: every review leg has its status)', () => {
  it('the four steps, payment readiness, approve and reject, activate and suspend', () => {
    expect(named('IDENTITY_PENDING')).toEqual(['step:identity']);
    expect(named('DOCUMENTS_PENDING')).toEqual(['step:documents']);
    expect(named('PAYMENT_PENDING')).toEqual(['payment_readiness']);
    expect(named('TRAINING_PENDING')).toEqual(['step:training']);
    expect(named('SANDBOX_TEST')).toEqual(['step:sandbox']);
    expect(named('REVIEW')).toEqual(['approve', 'reject']);
    expect(named('APPROVED')).toEqual(['activate', 'suspend']);
    expect(named('ACTIVE')).toEqual(['suspend']);
    for (const status of [
      'INVITED',
      'PROFILE_STARTED',
      'REJECTED',
      'SUSPENDED',
      'INACTIVE',
    ] as const) {
      expect(named(status), status).toEqual([]);
    }
  });

  it('the background check until a terminal status; the evidence read while a decision is open', () => {
    expect(backgroundCheckOffered('REVIEW')).toBe(true);
    expect(backgroundCheckOffered('ACTIVE')).toBe(true);
    expect(backgroundCheckOffered('REJECTED')).toBe(false);
    expect(backgroundCheckOffered('INACTIVE')).toBe(false);
    expect(evidenceOffered('SUBMITTED')).toBe(true);
    expect(evidenceOffered('VERIFYING')).toBe(true);
    for (const status of ['VERIFIED', 'REJECTED', 'EXPIRING', 'EXPIRED'] as const) {
      expect(evidenceOffered(status), status).toBe(false);
    }
  });
});
