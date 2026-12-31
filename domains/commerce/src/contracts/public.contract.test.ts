import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import * as publicContract from './public.js';

const strip = (file: string): string =>
  readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    '',
  );

describe('FIX-COM-001 public contract surface (AC-5, AC-6)', () => {
  test('the runtime exports are the closed vocabularies and nothing else', () => {
    expect(Object.keys(publicContract).sort()).toEqual([
      'DISPUTE_STATUSES',
      'PAYMENT_STATES',
      'PAYOUT_STATES',
      'RECONCILIATION_ITEM_STATUSES',
      'REFUND_STATUSES',
    ]);
  });

  test('the source names no repository, row, SQL, Transaction or infrastructure module', () => {
    expect(strip('./public.ts')).not.toMatch(
      /Repository|Transaction|infrastructure|\bRow\b|\.sql\b|platform-database/,
    );
  });

  test('the source exports no amount, provider reference or model type, and no DTO ahead of FIX-COM-002', () => {
    expect(strip('./public.ts')).not.toMatch(/Amount|Minor|Reference|Money|model\.js|Dto\b/);
  });

  // FIX-COM-004 Part 1 (plan D-4): the eight registered identities, the producer and the
  // consumed types; payload types are type-only. FIX-COM-002 Part 3 (P3-D9): the four payout events
  test('the events entry exports the registered identities and nothing else', async () => {
    const events = await import('./events.js');
    expect(Object.keys(events).sort()).toEqual([
      'COMMERCE_CONSUMED_EVENT_TYPES',
      'COMMERCE_PRODUCER',
      'COMMERCE_PUBLISHED_EVENTS',
      'DISPUTE_OPENED',
      'DISPUTE_RESOLVED',
      'PAYEE_SETUP_REQUESTED',
      'PAYMENT_AUTHORIZATION_FAILED',
      'PAYMENT_AUTHORIZATION_VOIDED',
      'PAYMENT_AUTHORIZED',
      'PAYMENT_CAPTURED',
      'PAYMENT_CAPTURE_FAILED',
      'PAYMENT_CREATED',
      'PAYOUT_ELIGIBLE',
      'PAYOUT_FAILED',
      'PAYOUT_HELD',
      'PAYOUT_PAID',
      'PAYOUT_RELEASED',
      'RECONCILIATION_EXCEPTION_CREATED',
      'REFUND_COMPLETED',
      'REFUND_REQUESTED',
      'RETIRED_COMMERCE_EVENTS',
    ]);
    expect(events.COMMERCE_PUBLISHED_EVENTS.map((e) => e.eventType)).toEqual([
      'fixora.commerce.payment_created',
      'fixora.commerce.payment_authorized',
      'fixora.commerce.payment_authorization_failed',
      'fixora.commerce.payment_authorization_voided',
      'fixora.commerce.payment_captured',
      'fixora.commerce.payment_capture_failed',
      'fixora.commerce.refund_requested',
      'fixora.commerce.refund_completed',
      'fixora.commerce.dispute_opened',
      'fixora.commerce.dispute_resolved',
      'fixora.commerce.payout_eligible',
      'fixora.commerce.payout_held',
      'fixora.commerce.payout_released',
      'fixora.commerce.payout_failed',
      'fixora.commerce.payout_paid',
      'fixora.commerce.reconciliation_exception_created',
      'fixora.commerce.payee_setup_requested',
    ]);
  });
});
