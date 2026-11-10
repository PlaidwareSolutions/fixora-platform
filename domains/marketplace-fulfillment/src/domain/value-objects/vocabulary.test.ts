import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  APPOINTMENT_STATES,
  DISPATCH_MODES,
  ELIGIBILITY_RESULTS,
  JOB_OFFER_STATES,
  LOCATION_RETENTION_CLASSES,
  OPERATION_AGGREGATES,
  SERVICE_REQUEST_STATES,
  isAppointmentState,
  isDispatchMode,
  isEligibilityResult,
  isJobOfferState,
  isLocationRetentionClass,
  isOperationAggregate,
  isServiceRequestState,
} from './vocabulary.js';

const specification = readFileSync(
  fileURLToPath(
    new URL('../../../../../docs/04-domains/05-marketplace-fulfillment.md', import.meta.url),
  ),
  'utf8',
);

/** The state names of one machine in specification section 5, read from its code block. */
function statesOf(machine: string): string[] {
  const section = specification.slice(
    specification.indexOf('# 5. State Machines'),
    specification.indexOf('# 6. Non-Negotiable Invariants'),
  );
  const start = section.indexOf(`${machine}:`);
  const next = section.slice(start + machine.length + 1);
  const end = next.search(/\n\n|```/);
  const block = next.slice(0, end === -1 ? undefined : end);
  return [...new Set(block.split(/[^A-Z_]+/).filter((token) => /^[A-Z][A-Z_]+$/.test(token)))];
}

describe('the closed vocabularies (FIX-FUL-001 D-4)', () => {
  test('each state vocabulary equals the states of specification section 5, no more and no fewer', () => {
    expect([...SERVICE_REQUEST_STATES].sort()).toEqual(statesOf('ServiceRequest').sort());
    expect([...JOB_OFFER_STATES].sort()).toEqual(statesOf('JobOffer').sort());
    expect([...APPOINTMENT_STATES].sort()).toEqual(statesOf('Appointment').sort());
  });

  test('every list is unique and its guard accepts exactly its members', () => {
    const lists = [
      [SERVICE_REQUEST_STATES, isServiceRequestState],
      [JOB_OFFER_STATES, isJobOfferState],
      [APPOINTMENT_STATES, isAppointmentState],
      [ELIGIBILITY_RESULTS, isEligibilityResult],
      [DISPATCH_MODES, isDispatchMode],
      [LOCATION_RETENTION_CLASSES, isLocationRetentionClass],
      [OPERATION_AGGREGATES, isOperationAggregate],
    ] as const;
    for (const [values, guard] of lists) {
      expect(new Set(values).size).toBe(values.length);
      for (const value of values) expect(guard(value)).toBe(true);
      expect(guard('NOT_A_MEMBER')).toBe(false);
      expect(guard(undefined)).toBe(false);
    }
  });

  test('an ineligible technician has no value to be stored as (invariants 1 and 4)', () => {
    expect([...ELIGIBILITY_RESULTS]).toEqual(['ELIGIBLE', 'OVERRIDDEN']);
  });

  test('the location retention class is one named placeholder with no duration (OD-W4-05)', () => {
    expect([...LOCATION_RETENTION_CLASSES]).toEqual(['FULFILLMENT_LOCATION_RETENTION_UNDECIDED']);
  });
});
