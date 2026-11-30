import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import * as publicContract from './public.js';

describe('FIX-SUP-001 public contract surface', () => {
  test('the runtime exports are the closed vocabularies, the one facade factory (FIX-ID-007) and the pure eligibility check (FIX-FUL-002)', () => {
    expect(Object.keys(publicContract).sort()).toEqual([
      'CREDENTIAL_KINDS',
      'CREDENTIAL_STATUSES',
      'ELIGIBILITY_REASONS',
      'EVIDENCE_DELETION_STATUSES',
      'EVIDENCE_PROCESSING_STATUSES',
      'EVIDENCE_RETENTION_POLICIES',
      'TECHNICIAN_STATUSES',
      // FIX-FUL-009 review M3: Supply's coverage rule, answered through the facade
      'coverageOfArea',
      'createMarketplaceSupplyFacade',
      'evaluateEligibility',
    ]);
  });

  test('the source names no repository, row, SQL, Transaction or infrastructure module', () => {
    const source = readFileSync(fileURLToPath(new URL('./public.ts', import.meta.url)), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(code).not.toMatch(
      /Repository|Transaction|infrastructure|\bRow\b|\.sql\b|platform-database/,
    );
  });

  test('the events entry exports the fourteen identities and constants of FIX-SUP-004, and no repository or persistence name', async () => {
    const events = await import('./events.js');
    expect(Object.keys(events).sort()).toEqual(
      [
        // G-SUP-DEL-1: the held report's consumed event
        'ACCOUNT_ERASURE_REQUESTED_EVENT_TYPE',
        'CLAIM_OPENED_EVENT_TYPE',
        'CONTRACTOR_CREATED',
        'CREDENTIAL_EXPIRED',
        'CREDENTIAL_EXPIRING',
        'CREDENTIAL_REJECTED',
        'CREDENTIAL_SUBMITTED',
        'CREDENTIAL_VERIFIED',
        'ELIGIBILITY_BLOCK_CLEARED_EVENT_TYPE',
        'ELIGIBILITY_BLOCK_CREATED_EVENT_TYPE',
        'INSURANCE_RECORDED',
        'POLICY_VERSION_ACTIVATED_EVENT_TYPE',
        'SERVICE_ZONE_CHANGED',
        'SUPPLY_AGGREGATES',
        'SUPPLY_EVENTS',
        'SUPPLY_PRODUCER',
        'TECHNICIAN_ACTIVATED',
        'TECHNICIAN_APPROVED',
        'TECHNICIAN_AVAILABILITY_CHANGED',
        'TECHNICIAN_CREATED',
        'TECHNICIAN_INVITED',
        'TECHNICIAN_SUSPENDED',
      ].sort(),
    );
    const source = readFileSync(fileURLToPath(new URL('./events.ts', import.meta.url)), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(code).not.toMatch(
      /Repository|Transaction|infrastructure|\bRow\b|\.sql\b|platform-database/,
    );
  });
});
