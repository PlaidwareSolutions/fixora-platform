import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import * as publicContract from './public.js';

const strip = (file: string): string =>
  readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    '',
  );

describe('FIX-FUL-001 public contract surface', () => {
  test('the runtime exports are the closed vocabularies and nothing else', () => {
    expect(Object.keys(publicContract).sort()).toEqual([
      'APPOINTMENT_STATES',
      'DISPATCH_MODES',
      'ELIGIBILITY_RESULTS',
      'JOB_OFFER_STATES',
      'SERVICE_REQUEST_STATES',
    ]);
  });

  test('the source names no repository, row, SQL, Transaction or infrastructure module', () => {
    expect(strip('./public.ts')).not.toMatch(
      /Repository|Transaction|infrastructure|\bRow\b|\.sql\b|platform-database/,
    );
  });

  test('the source exports no technician position, ETA, price or address name', () => {
    expect(strip('./public.ts')).not.toMatch(/Location|Eta\b|ETA|Price|Payment|Address/);
  });

  test('the events entry exports the sixteen identities of section 9 (the last two are G-FUL-002-1 and G-ID-009-4) and the consumed types (FIX-FUL-004)', async () => {
    const events = await import('./events.js');
    expect(events.FULFILLMENT_EVENTS.map((e) => e.constant)).toEqual([
      'SERVICE_REQUESTED',
      'MATCHING_STARTED',
      'MATCH_CANDIDATES_GENERATED',
      'JOB_OFFERED',
      'JOB_ACCEPTED',
      'JOB_DECLINED',
      'JOB_OFFER_EXPIRED',
      'TECHNICIAN_ASSIGNED',
      'APPOINTMENT_SCHEDULED',
      'APPOINTMENT_RESCHEDULED',
      'APPOINTMENT_CANCELLED',
      'TECHNICIAN_EN_ROUTE',
      'TECHNICIAN_ARRIVED',
      'MANUAL_DISPATCH_REQUIRED',
      'REQUEST_CLOSED_BEFORE_WORK',
      'HOMEOWNER_QUESTION_ASKED',
    ]);
    for (const event of events.FULFILLMENT_EVENTS) {
      expect(event.eventType).toBe(
        `fixora.marketplace_fulfillment.${event.constant.toLowerCase()}`,
      );
      expect(event.version).toBe(1);
    }
    expect(events.FULFILLMENT_PRODUCER).toBe('marketplace-fulfillment');
  });
});
