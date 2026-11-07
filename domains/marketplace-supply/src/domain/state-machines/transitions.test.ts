import { describe, expect, test } from 'vitest';

import { CREDENTIAL_STATUSES, TECHNICIAN_STATUSES } from '../value-objects/vocabulary.js';
import {
  CREDENTIAL_OPERATIONS,
  CREDENTIAL_TRANSITIONS,
  TECHNICIAN_OPERATIONS,
  TECHNICIAN_TRANSITIONS,
  TERMINAL_CREDENTIAL_STATUSES,
  TERMINAL_TECHNICIAN_STATUSES,
  technicianTarget,
} from './transitions.js';

describe('the transition tables (plan section 2)', () => {
  test('every row uses known values, no pair repeats, and every operation has a row', () => {
    const technicianPairs = TECHNICIAN_TRANSITIONS.map((t) => `${t.from}|${t.operation}`);
    expect(new Set(technicianPairs).size).toBe(technicianPairs.length);
    for (const t of TECHNICIAN_TRANSITIONS) {
      expect(TECHNICIAN_STATUSES).toContain(t.from);
      expect(TECHNICIAN_STATUSES).toContain(t.to);
    }
    for (const operation of TECHNICIAN_OPERATIONS) {
      expect(
        TECHNICIAN_TRANSITIONS.some((t) => t.operation === operation),
        operation,
      ).toBe(true);
    }
    const credentialPairs = CREDENTIAL_TRANSITIONS.map((t) => `${t.from}|${t.operation}`);
    expect(new Set(credentialPairs).size).toBe(credentialPairs.length);
    for (const t of CREDENTIAL_TRANSITIONS) {
      expect(CREDENTIAL_STATUSES).toContain(t.from);
      expect(CREDENTIAL_STATUSES).toContain(t.to);
    }
    for (const operation of CREDENTIAL_OPERATIONS) {
      expect(
        CREDENTIAL_TRANSITIONS.some((t) => t.operation === operation),
        operation,
      ).toBe(true);
    }
  });

  test('the tables hold the planned number of rows, independent of the plan file', () => {
    expect(TECHNICIAN_TRANSITIONS).toHaveLength(23);
    expect(CREDENTIAL_TRANSITIONS).toHaveLength(5);
  });

  test('terminal states are terminal', () => {
    for (const status of TERMINAL_TECHNICIAN_STATUSES) {
      expect(TECHNICIAN_TRANSITIONS.filter((t) => t.from === status)).toEqual([]);
    }
    for (const status of TERMINAL_CREDENTIAL_STATUSES) {
      expect(CREDENTIAL_TRANSITIONS.filter((t) => t.from === status)).toEqual([]);
    }
  });

  test('every non-terminal technician can reach INACTIVE, so every case can end', () => {
    for (const status of TECHNICIAN_STATUSES) {
      if ((TERMINAL_TECHNICIAN_STATUSES as readonly string[]).includes(status)) continue;
      expect(technicianTarget(status, 'deactivateTechnician'), status).toBe('INACTIVE');
    }
  });

  test('D-3: SUSPENDED has no way back to ACTIVE, and the onboarding order has no shortcut', () => {
    expect(TECHNICIAN_TRANSITIONS.filter((t) => t.from === 'SUSPENDED').map((t) => t.to)).toEqual([
      'INACTIVE',
    ]);
    expect(TECHNICIAN_TRANSITIONS.filter((t) => t.to === 'ACTIVE').map((t) => t.from)).toEqual([
      'APPROVED',
    ]);
    expect(TECHNICIAN_TRANSITIONS.filter((t) => t.to === 'APPROVED').map((t) => t.from)).toEqual([
      'REVIEW',
    ]);
  });

  test('a credential reaches EXPIRED only through EXPIRING, as specification section 5 draws it', () => {
    expect(CREDENTIAL_TRANSITIONS.filter((t) => t.to === 'EXPIRED').map((t) => t.from)).toEqual([
      'EXPIRING',
    ]);
  });
});
