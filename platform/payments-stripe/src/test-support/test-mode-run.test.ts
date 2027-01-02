import { describe, expect, test } from 'vitest';

import { UNPROVEN_PAYMENT_CASES } from '../unproven-cases.js';
import { stripeStandIn } from './stripe-stand-in.js';
import { differences, main } from './test-mode-run.js';

/**
 * The run of the port suite in Stripe's test mode (FIX-COM-006 box 4, plan P2-10), against a stand-in.
 * It proves what the run does and prints; it proves nothing about Stripe.
 */
const ACCOUNT = 'acct_1SignedUpCompany';
const parts = (prefix: string, mode: string) => `${prefix}_${mode}_Fixture1234`;
const ENV = {
  STRIPE_SMOKE_SECRET_KEY: parts('rk', 'test'),
  STRIPE_SMOKE_CONNECTED_ACCOUNT: ACCOUNT,
};

interface Printed {
  commit: string;
  status: string;
  cases: number;
  passed: Record<string, number>;
  failed: number;
  notReached: { case: string; reason: string; anotherRunMayReachIt: boolean }[];
  results: { case: string; madeBy: string; outcome: string; stripe: string[] }[];
  beyond: { case: string; outcome: string; reason?: string; stripe: string[] }[];
  fixtures: {
    objects: { fixture: string; differs: string[] }[];
    errors: { error: string; fixture: boolean }[];
  };
}

const COMMIT = 'a'.repeat(40);

async function run(
  standIn = stripeStandIn(),
  argv: string[] = [],
  env: NodeJS.ProcessEnv = ENV,
): Promise<{ code: number; text: string; record: Printed }> {
  const out: string[] = [];
  const code = await main(argv, env, {
    ...standIn,
    write: (text) => out.push(text),
    commit: () => COMMIT,
  });
  const text = out.join('');
  return { code, text, record: (text.startsWith('{') ? JSON.parse(text) : {}) as Printed };
}

/** `unproven-cases.json`: that it is what the run calls out of reach is `unproven-cases.test.ts`. */
const NEVER = UNPROVEN_PAYMENT_CASES.map((one) => one.case);

// several of these run every case: a moment alone, close to vitest's 5 s on a busy CI machine. Below the
// Stripe client's own 15 s, so a case that hangs still fails here
describe('the port suite in test mode', { timeout: 14_000 }, () => {
  test('runs every case of the suite, and says which ones no run can reach', async () => {
    const { code, record } = await run();
    expect(record.results.filter(({ outcome }) => outcome.startsWith('failed'))).toEqual([]);
    expect(record.notReached.map((one) => one.case)).toEqual(NEVER);
    expect(record.notReached.every((one) => !one.anotherRunMayReachIt)).toBe(true);
    // a gap is never a pass
    expect(record.status).toBe('INCOMPLETE');
    expect(code).toBe(0);
    const { stripe = 0, line = 0, altered = 0, spoiled = 0, table = 0 } = record.passed;
    expect(record.passed).toEqual({ stripe: 64, line: 31, altered: 31, spoiled: 12, table: 1 });
    expect(stripe + line + altered + spoiled + table + record.notReached.length).toBe(record.cases);
    // 64 answers and 4 failures of each of the 20 methods, and the table itself
    expect(record.cases).toBe(145);
  });

  test('prints no id, key, address or message', async () => {
    const standIn = stripeStandIn();
    const { text } = await run(standIn);
    expect(standIn.ids.length).toBeGreaterThan(100);
    for (const secret of [...standIn.ids, ACCOUNT, ENV.STRIPE_SMOKE_SECRET_KEY]) {
      expect(text).not.toContain(secret);
    }
    expect(text).not.toMatch(
      /https?:|No such|(acct|cus|pi|ch|re|po|dp|pm|seti|req)_[A-Za-z0-9]{8}/,
    );
  });

  test('a failure prints no id either, and fails the run', async () => {
    const standIn = stripeStandIn({
      change: (path, body) =>
        body.object === 'refund' ? { ...body, id: 're_AnotherRefund00001', amount: 1 } : body,
    });
    const { code, text, record } = await run(standIn, ['--only=refund,listRefunds']);
    expect(record.status).toBe('FAILED');
    expect(code).toBe(1);
    expect(record.results.find((one) => one.case === 'refund: SUCCEEDED')?.outcome).toContain(
      'the amount the provider stated',
    );
    for (const id of [...standIn.ids, 're_AnotherRefund00001']) expect(text).not.toContain(id);
  });

  test('a comparison whose own text would show the values says only that they differ', async () => {
    const { text, record } = await run(stripeStandIn({ everyPaymentExists: true }), [
      '--only=getPaymentStatus',
    ]);
    expect(record.results.find((one) => one.case === 'getPaymentStatus: NOT_FOUND')?.outcome).toBe(
      'failed: another answer than expected',
    );
    expect(text).not.toContain('NoSuchPayment');
    expect(text).not.toContain(ACCOUNT);
  });

  test("an outcome made on our side is never shown as Stripe's", async () => {
    const { record } = await run();
    const made = (name: string) => record.results.find((one) => one.case === name)?.madeBy;
    expect(made('authorize: SUCCEEDED')).toBe('STRIPE');
    expect(made('authorize: DECLINED')).toBe('STRIPE');
    // a new hold in place of an earlier one: the card is read first, then the hold is asked for
    expect(made('replaceAuthorization: SUCCEEDED')).toBe('STRIPE');
    expect(made('replaceAuthorization: DECLINED')).toBe('STRIPE');
    expect(made('replaceAuthorization: PENDING')).toBe('ALTERED');
    expect(made('replaceAuthorization: OTHER_AMOUNT')).toBe('ALTERED');
    const asked = (outcome: string) =>
      record.results.find((one) => one.case === `replaceAuthorization: ${outcome}`)?.stripe;
    expect(asked('SUCCEEDED')).toEqual([
      '200 payment_intent requires_capture',
      '200 payment_intent requires_capture',
    ]);
    expect(asked('DECLINED')).toEqual([
      '200 payment_intent requires_confirmation',
      '402 card_error card_declined',
    ]);
    expect(made('refund: PROVIDER_OUTCOME_UNKNOWN')).toBe('STRIPE');
    expect(made('getPayeeStatus: PROVIDER_OUTCOME_UNKNOWN')).toBe('LINE');
    for (const { case: name, madeBy } of record.results) {
      if (name.endsWith('PROVIDER_UNAVAILABLE')) expect(madeBy, name).toBe('LINE');
      if (name.endsWith('PROVIDER_INVALID_RESPONSE') && !NEVER.includes(name)) {
        expect(madeBy, name).toBe('ALTERED');
      }
    }
    expect(made('createPayout: SUCCEEDED')).toBe('ALTERED');
    expect(made('capture: DECLINED')).toBe('-');
  });

  test('a payout that Stripe pays at once is shown as altered, and never as its own answer', async () => {
    const madeBy = async (paysAtOnce: boolean) => {
      const { record } = await run(stripeStandIn({ paysAtOnce }), ['--only=getPayoutStatus']);
      expect(record.failed).toBe(0);
      return ['PENDING', 'DECLINED'].map(
        (one) => record.results.find((at) => at.case === `getPayoutStatus: ${one}`)?.madeBy,
      );
    };
    expect(await madeBy(true)).toEqual(['ALTERED', 'ALTERED']);
    expect(await madeBy(false)).toEqual(['STRIPE', 'STRIPE']);
  });

  test('a refusal we caused with an unknown field is told as such, and is not Stripe finding a fault', async () => {
    const { record } = await run();
    const spoiled = record.results.filter((one) => one.madeBy === 'SPOILED');
    expect(spoiled).toHaveLength(12);
    for (const one of spoiled) {
      expect(one.case).toContain('PROVIDER_REJECTED');
      const refused = '400 invalid_request_error parameter_unknown';
      // the earlier hold is read untouched; only the request for the new one is spoiled
      const readBefore = one.case.startsWith('replaceAuthorization')
        ? ['200 payment_intent requires_capture']
        : [];
      expect(one.stripe).toEqual([...readBefore, refused]);
    }
  });

  test('beyond the suite: a refused key or company stays unclear, and a charge without a fee is refunded', async () => {
    const { record } = await run();
    expect(record.beyond.map(({ outcome, stripe }) => [outcome, stripe.at(-1)])).toEqual([
      ['as expected', '403 invalid_request_error account_invalid (no request id)'],
      ['as expected', '401 invalid_request_error - (no request id)'],
      ['as expected', '400 invalid_request_error -'],
      ['as expected', '200 refund succeeded'],
      ['as expected', '200 refund succeeded'],
      ['as expected', '200 list'],
      ['as expected', '200 list'],
      ['as expected', '200 payment_intent canceled'],
      ['as expected', '200 list'],
    ]);
    // one that goes another way fails the run, also when every case of the suite passes
    const standIn = stripeStandIn();
    const other = await run(
      {
        ...standIn,
        fetch: async (url, init) => {
          const answer = await standIn.fetch(url, init);
          if (answer.status === 403) answer.headers.set('request-id', 'req_StandIn');
          return answer;
        },
      },
      ['--only=createCustomerReference'],
    );
    expect(other.record.results.every((one) => one.outcome === 'passed')).toBe(true);
    expect(other.record.beyond.map((one) => one.outcome)).toEqual([
      'failed: PROVIDER_REJECTED, expected PROVIDER_OUTCOME_UNKNOWN',
    ]);
    expect(other.code).toBe(1);
  });

  test('beyond the suite: a payout that is paid before it can be cancelled is told, and fails no run', async () => {
    const { record } = await run(stripeStandIn({ paysAtOnce: true }), ['--only=listPayouts']);
    expect(record.beyond).toMatchObject([
      {
        outcome: 'not reached',
        reason: expect.stringContaining('paid every test payout') as string,
      },
    ]);
    expect(record.failed).toBe(0);
  });

  test('beyond the suite: a cancellation refused for another reason fails the run', async () => {
    const standIn = stripeStandIn();
    const { record, code } = await run(
      {
        ...standIn,
        fetch: (url, init) =>
          url.endsWith('/cancel')
            ? Promise.resolve(
                Response.json(
                  { error: { type: 'invalid_request_error', message: 'no' } },
                  { status: 400 },
                ),
              )
            : standIn.fetch(url, init),
      },
      ['--only=listPayouts'],
    );
    expect(record.beyond[0]?.outcome).toMatch(/^failed: /);
    expect([record.failed, code]).toEqual([1, 1]);
  });

  test('beyond the suite: a case that could not be prepared fails the run, with its reason', async () => {
    const empty = stripeStandIn({
      change: (path, body) => (path === '/v1/balance' ? { ...body, available: [] } : body),
    });
    const { record, code } = await run(empty, ['--only=refund']);
    const outcomes = record.beyond.map(({ outcome }) => outcome);
    expect(outcomes).toContain('failed: the available balance did not grow');
    expect(outcomes).not.toContain('not reached');
    expect(code).toBe(1);
  });

  test('a payout still on its way is not reached, and a later run may reach it', async () => {
    const { record } = await run(stripeStandIn({ payoutsArrive: false }), [
      '--only=getPayoutStatus',
    ]);
    expect(record.notReached.map((one) => [one.case, one.anotherRunMayReachIt])).toEqual([
      ['getPayoutStatus: SUCCEEDED', true],
      ['getPayoutStatus: OTHER_AMOUNT', true],
    ]);
    expect(record.failed).toBe(0);
  });

  test('payouts are by hand again after the case that changes it, also when that case fails', async () => {
    for (const change of [undefined, () => ({})]) {
      const standIn = stripeStandIn(
        change === undefined
          ? {}
          : { change: (path, body) => (path.startsWith('/v1/accounts/') ? change() : body) },
      );
      await run(standIn, ['--only=getPayeeStatus']);
      expect(standIn.interval()).toBe('manual');
    }
  });

  test('a run of some methods is never the whole suite', async () => {
    const { record } = await run(stripeStandIn(), ['--only=createPaymentEntry']);
    expect(record.failed + record.notReached.length).toBe(0);
    expect(record.status).toBe('INCOMPLETE');
    expect((await run(stripeStandIn(), ['--only=noSuchMethod'])).code).toBe(1);
  });

  test('without the variables, or with a live key, it sends nothing and is a failure', async () => {
    const standIn = stripeStandIn();
    const live = parts('sk', 'live');
    for (const env of [
      {},
      { ...ENV, STRIPE_SMOKE_CONNECTED_ACCOUNT: '' },
      { ...ENV, STRIPE_SMOKE_SECRET_KEY: live },
      { ...ENV, STRIPE_SMOKE_SECRET_KEY: parts('rk', 'live') },
    ]) {
      const { code, text } = await run(standIn, [], env);
      expect(code).toBe(1);
      expect(text).toContain('FAILED');
      expect(text).not.toContain(live);
    }
    expect(standIn.ids).toEqual([]);
  });
});

describe('the comparison with the fixtures', () => {
  test('names a field that is absent or of another kind, never its value', () => {
    expect(
      differences(
        { id: 'x', amount: 1, fees: [{ type: 'a' }], note: null, metadata: { a: 'b' } },
        { id: 'secret', amount: null, fees: [{}], note: 'secret' },
      ),
    ).toEqual([
      'amount: fixture number, Stripe null',
      'fees[].type: fixture string, Stripe absent',
    ]);
  });

  test('the record names the commit it was made on', async () => {
    const { record } = await run(stripeStandIn(), ['--only=getPayeeStatus']);
    expect(record.commit).toBe(COMMIT);
  });

  test('a broken line is not taken for Stripe refusing to give back a fee', async () => {
    const standIn = stripeStandIn();
    for (const broken of [
      () => Promise.reject(new TypeError('fetch failed')),
      () => Promise.resolve(new Response('{"error":{"type":"api_error"}}', { status: 500 })),
    ]) {
      const { record, code } = await run(
        {
          ...standIn,
          // only the direct request of that check asks for the fee without an idempotency key
          fetch: (url, init) =>
            typeof init.body === 'string' &&
            init.body.includes('refund_application_fee') &&
            new Headers(init.headers).get('idempotency-key')?.startsWith('fixora.') !== true
              ? broken()
              : standIn.fetch(url, init),
        },
        ['--only=refund'],
      );
      expect(record.beyond[0]?.outcome).toMatch(/^failed: /);
      expect(code).toBe(1);
    }
  });

  test('compares the charge read before a refund with the fixture of that read', async () => {
    const { record } = await run(stripeStandIn(), ['--only=refund']);
    expect(record.fixtures.objects).toContainEqual(
      expect.objectContaining({ fixture: 'payment_intent_read_before_refund', differs: [] }),
    );
  });

  test('lists the errors Stripe gave and whether a fixture has them', async () => {
    const { record } = await run(stripeStandIn(), ['--only=createPayout,getPayoutStatus']);
    expect(record.fixtures.errors).toContainEqual(
      expect.objectContaining({
        error: '400 invalid_request_error balance_insufficient',
        fixture: true,
      }),
    );
    expect(record.fixtures.errors).toContainEqual(
      expect.objectContaining({
        error: '400 invalid_request_error parameter_unknown',
        fixture: true,
      }),
    );
  });
});
