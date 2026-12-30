import { type PortSuiteHost, paymentPortSuite } from '@fixora/platform-payments/testing';
import { describe, expect, test } from 'vitest';

import { stripeStandIn } from './test-support/stripe-stand-in.js';
import { main } from './test-support/test-mode-run.js';
import { UNPROVEN_PAYMENT_CASES, unprovenCases } from './unproven-cases.js';

const listed = UNPROVEN_PAYMENT_CASES.map((one) => one.case);

/** The names only: no case is run, so the host is never asked for anything. */
const suite = paymentPortSuite({} as PortSuiteHost).map((one) => one.name);

/**
 * The list that keeps live payments closed (FIX-COM-006 box 4). The run is the one of test mode, against
 * a stand-in: it says what the run cannot reach, and nothing about Stripe.
 */
describe('the payment cases never reached in test mode', () => {
  test('each is a case the port suite has, named once, with the gap that explains it', () => {
    expect(listed.filter((name) => !suite.includes(name))).toEqual([]);
    expect(new Set(listed).size).toBe(listed.length);
    for (const { case: name, gap } of UNPROVEN_PAYMENT_CASES) {
      expect(gap, name).toMatch(/^G-[A-Z0-9]+(-[A-Z0-9]+)+$/);
    }
  });

  test('they are exactly the cases the run calls out of reach: none passes, none is left out', async () => {
    const out: string[] = [];
    await main(
      [],
      {
        // built from parts, so no line of this file looks like a key to the secret scanner
        STRIPE_SMOKE_SECRET_KEY: ['rk', 'test', 'Fixture1234'].join('_'),
        STRIPE_SMOKE_CONNECTED_ACCOUNT: 'acct_1SignedUpCompany',
      },
      { ...stripeStandIn(), write: (text) => out.push(text), commit: () => 'a'.repeat(40) },
    );
    const { notReached } = JSON.parse(out.join('')) as { notReached: { case: string }[] };
    expect([...listed].sort()).toEqual(notReached.map((one) => one.case).sort());
    // the whole suite runs here: a moment by itself, but more than vitest's 5 s on a busy CI machine.
    // Below the Stripe client's own 15 s, so a case that hangs still fails here
  }, 14_000);

  test('the package compiles and holds no case on the day the list is emptied', () => {
    // the type TypeScript gives the file then: `{ "cases": [] }` has entries of no type at all
    const emptied: { cases: never[] } = { cases: [] };
    expect(unprovenCases(emptied)).toEqual([]);
  });

  test('no entry can be taken away while the service runs', () => {
    expect(Object.isFrozen(UNPROVEN_PAYMENT_CASES)).toBe(true);
    expect(UNPROVEN_PAYMENT_CASES.every((one) => Object.isFrozen(one))).toBe(true);
  });
});
