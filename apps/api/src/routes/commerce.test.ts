import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  COMMERCE_RULE_ERRORS,
  type CommerceApplication,
} from '@fixora/domain-commerce/application';
import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import type { ApiRequest } from '../http/router.js';
import { stubCommerceRoutes } from '../test-support/domains.js';
import { commerceRoutes } from './commerce.js';

/**
 * FIX-COM-002 acceptance "No route accepts or returns card data" and "An amount supplied by a
 * client is ignored or refused" (plan D-15, D-20), held on the published contract the routes are
 * compared with (`api.contract.test.ts`): every schema a Commerce operation reads or answers, walked
 * through its references, names no card, bank, credential or token field; every request body is
 * closed; the hold, the raise and the charge take no amount.
 */
type Schema = Record<string, unknown>;
const document = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../../../../contracts/generated/api/openapi.json', import.meta.url)),
    'utf8',
  ),
) as {
  paths: Record<string, Record<string, Schema>>;
  components: { schemas: Record<string, Schema> };
};

const OPERATIONS = [
  'createPayment',
  'getPaymentStatus',
  'getPayment',
  'getRefund',
  'authorizePayment',
  'adjustAuthorization',
  // G-COM-005-33: the successors, which name the scope that the payer saw
  'authorizePaymentV2',
  'adjustAuthorizationV2',
  'capturePayment',
  // G-COM-005-1: the successor, with a required reason
  'capturePaymentV2',
  // FIX-COM-005 (owner's answer of 2026-12-24): a staff member tries a declined charge again
  'retryDeclinedCapture',
  // G-COM-005-9: one more read of a capture whose amount differs
  'checkCaptureAgain',
  'refundPayment',
  // FIX-COM-005 (OD-COM-003-03): a staff member sends a declined refund again
  'retryDeclinedRefund',
  // G-COM-005-13: a staff member withdraws a refund that was never sent
  'withdrawUnsentRefund',
  // G-COM-005-40: two staff members record a refund that was given back another way
  'proposeRefundOutside',
  'confirmRefundOutside',
  'withdrawRefundOutside',
  // FIX-COM-005 box 4: the staff decisions about a kept hold
  'getKeptHoldOptions',
  'freeKeptHold',
  'proposeKeptHoldCharge',
  'confirmKeptHoldCharge',
  'withdrawKeptHoldCharge',
  'reconcilePayment',
  // G-COM-005-5: the staff check of every dispute of a payment
  'checkPaymentDisputes',
  'resolveReconciliationItem',
  'resolveUnmatchedReconciliationItem',
  'settleReconciliationItemOutside',
  // G-COM-002-9: a staff member settles a homeowner's unclear customer record
  'recoverCustomerRecord',
  // G-COM-002-11 (b): the same for a contractor company's account
  'recoverPayeeAccount',
  'getPaymentAsStaff',
  // FIX-OPSW-008: the open reconciliation items
  'listReconciliationItems',
  // G-COM-006-3: every event of an item about unreadable events
  'listUnreadableProviderEvents',
  // FIX-COM-002 Part 3 (P3-D5, P3-D6, P3-D11)
  'evaluatePayoutEligibility',
  'releasePayout',
  // FIX-COM-002 Part 10 (owner decision 2026-12-02): a staff member retries a failed payout
  'retryFailedPayout',
  // G-COM-005-9 (owner decision 2026-12-24): a second staff member repeats a release not taken
  'repeatPayoutRelease',
  // G-COM-005-9 (rules C and D): a staff member starts a refused or withheld payout again
  'startPayoutAgain',
  'getPayoutAsStaff',
  // FIX-COM-002 Part 8 (G-COM-002-8): a person's READ or CONFIRM for one release call
  'reconcilePayout',
  // FIX-TECH-013 (plan D-3): the technician's own earnings
  'getMyEarnings',
  // G-COM-002-1 (plan D-11): the payer's card entry
  'preparePaymentEntry',
  // FIX-CON-010 (plan D-3): the company's payout report
  'listContractorPayouts',
  'listContractorPayoutsV2',
  // FIX-CON-013: how far the company's own payment setup is
  'getOwnPayeeSetup',
  // FIX-CON-013 Part 2: the company starts it, or gets another address
  'startOwnPayeeSetup',
  'renewOwnPayeeSetupAddress',
  // FIX-COM-002 Part 11 (owner decision 2026-12-02): a staff member starts a payee's onboarding
  'startPayeeOnboarding',
  // FIX-OPSW-008: how far that setup is
  'getPayeeSetup',
  // G-COM-002-11 (a): another setup address for a company that has its account
  'renewPayeeOnboardingAddress',
];

function operation(id: string): Schema {
  for (const item of Object.values(document.paths)) {
    for (const op of Object.values(item)) if (op.operationId === id) return op;
  }
  throw new Error(`no operation ${id}`);
}

const resolve = (schema: Schema): Schema => {
  const ref = schema.$ref;
  if (typeof ref !== 'string') return schema;
  const name = ref.replace('#/components/schemas/', '');
  const found = document.components.schemas[name];
  if (found === undefined) throw new Error(`no schema ${name}`);
  return found;
};

/** Every property name reachable from a schema. */
function propertyNames(schema: Schema, seen = new Set<Schema>()): string[] {
  const s = resolve(schema);
  if (seen.has(s)) return [];
  seen.add(s);
  const names: string[] = [];
  const props = s.properties as Record<string, Schema> | undefined;
  for (const [name, child] of Object.entries(props ?? {})) {
    names.push(name, ...propertyNames(child, seen));
  }
  for (const key of ['items', 'oneOf', 'anyOf', 'allOf'] as const) {
    const value = s[key];
    const list = Array.isArray(value) ? value : value === undefined ? [] : [value];
    for (const child of list as Schema[]) names.push(...propertyNames(child, seen));
  }
  return names;
}

function requestSchema(op: Schema): Schema | undefined {
  const body = op.requestBody as
    { content: { 'application/json': { schema: Schema } } } | undefined;
  return body === undefined ? undefined : resolve(body.content['application/json'].schema);
}

function responseSchemas(op: Schema): Schema[] {
  return Object.entries(op.responses as Record<string, Schema>)
    .filter(([status]) => status.startsWith('2'))
    .map(([, response]) => {
      const content = (response as { content: { 'application/json': { schema: Schema } } }).content;
      return content['application/json'].schema;
    });
}

const CARD_DATA =
  /card|pan$|cvc|cvv|security_code|expir|account_number|routing|iban|bank|token|secret|password|ssn|tax_id/i;

describe('FIX-COM-002: no Commerce route accepts or returns card data', () => {
  test('the routes are exactly the published operations', () => {
    expect(
      commerceRoutes(stubCommerceRoutes())
        .map((r) => r.operationId)
        .sort(),
    ).toEqual([...OPERATIONS].sort());
    expect(commerceRoutes(undefined)).toEqual([]);
  });

  test.each(OPERATIONS)('%s: no card, bank, credential or token field in or out', (id) => {
    const op = operation(id);
    const request = requestSchema(op);
    const names = [
      ...(request === undefined ? [] : propertyNames(request)),
      ...responseSchemas(op).flatMap((schema) => propertyNames(schema)),
    ];
    expect(names.filter((name) => CARD_DATA.test(name))).toEqual([]);
    // the one provider-originated input is the opaque method reference: for a first hold, or a new one
    expect(names.includes('payment_method_reference')).toBe(
      ['authorizePayment', 'authorizePaymentV2', 'adjustAuthorizationV2'].includes(id),
    );
    if (request !== undefined) expect(request.additionalProperties, id).toBe(false);
  });

  test('no pattern of the contract refuses what the provider sends as the payment method reference', () => {
    // YAML reads a backslash in single quotes as it stands, so a doubled one is part of the pattern
    expect(JSON.stringify(document)).not.toMatch(/"pattern":"[^"]*\\{4}/);
    for (const id of ['authorizePayment', 'authorizePaymentV2', 'adjustAuthorizationV2']) {
      const properties = requestSchema(operation(id))?.properties as Record<string, Schema>;
      const reference = properties.payment_method_reference;
      // the command checks it (`isProviderReference`); the contract says the rule in words
      expect(reference, id).toMatchObject({ type: 'string' });
      expect(reference, id).not.toHaveProperty('pattern');
      expect(reference?.description, id).toContain('1 to 255 visible ASCII characters');
    }
  });

  test('G-COM-005-1: version 2 requires a reason; version 1 is deprecated and cannot carry one', () => {
    expect(requestSchema(operation('capturePaymentV2'))).toMatchObject({
      required: ['expected_version', 'reason'],
      additionalProperties: false,
    });
    // FIX-COM-005: the second try of a declined charge requires one too
    expect(requestSchema(operation('retryDeclinedCapture'))).toMatchObject({
      required: ['expected_version', 'reason'],
      additionalProperties: false,
    });
    // FIX-COM-005: a declined refund sent again requires one too
    expect(requestSchema(operation('retryDeclinedRefund'))).toMatchObject({
      required: ['expected_version', 'reason'],
      additionalProperties: false,
    });
    // G-COM-005-13: a withdrawn refund requires one too
    expect(requestSchema(operation('withdrawUnsentRefund'))).toMatchObject({
      required: ['expected_version', 'reason'],
      additionalProperties: false,
    });
    // G-COM-005-40: money given back another way needs one of each person
    expect(requestSchema(operation('proposeRefundOutside'))).toMatchObject({
      required: ['expected_version', 'amount', 'given_back_on', 'reference', 'reason'],
      additionalProperties: false,
    });
    for (const id of ['confirmRefundOutside', 'withdrawRefundOutside']) {
      expect(requestSchema(operation(id)), id).toMatchObject({
        required: ['expected_version', 'reason'],
        additionalProperties: false,
      });
    }
    const first = operation('capturePayment');
    expect(first.deprecated).toBe(true);
    expect(Object.keys(requestSchema(first)?.properties as object)).toEqual(['expected_version']);
  });

  test('G-COM-005-33: version 2 names the scope that the payer saw; version 1 is deprecated and cannot', () => {
    for (const id of ['authorizePayment', 'adjustAuthorization']) {
      expect(requestSchema(operation(`${id}V2`))?.required, id).toContain('scope_version_id');
      expect(operation(id).deprecated, id).toBe(true);
      expect(Object.keys(requestSchema(operation(id))?.properties as object), id).not.toContain(
        'scope_version_id',
      );
    }
  });

  test.each([
    'authorizePayment',
    'adjustAuthorization',
    'authorizePaymentV2',
    'adjustAuthorizationV2',
    'capturePayment',
    'capturePaymentV2',
    'retryDeclinedCapture',
    'checkCaptureAgain',
    'createPayment',
    'evaluatePayoutEligibility',
    'releasePayout',
    'retryDeclinedRefund',
    'retryFailedPayout',
    'repeatPayoutRelease',
    'startPayoutAgain',
    'reconcilePayout',
    'freeKeptHold',
    'withdrawKeptHoldCharge',
    'withdrawRefundOutside',
  ])(
    '%s takes no amount: the server reads the approved or held price (or the fixed payout amount)',
    (id) => {
      const request = requestSchema(operation(id));
      expect(Object.keys((request?.properties as object | undefined) ?? {})).not.toContain(
        'amount',
      );
    },
  );

  test.each(['confirmKeptHoldCharge', 'confirmRefundOutside'])(
    '%s: the second person may name the amount on the screen, and the stored one is what counts',
    (id) => {
      const request = requestSchema(operation(id));
      expect(Object.keys(request?.properties as object)).toContain('amount');
      expect(request?.required).not.toContain('amount');
    },
  );
});

describe('FIX-OPSW-008: every staff command about money (OD-W6-08)', () => {
  const commands = commerceRoutes(stubCommerceRoutes()).filter(
    (route) => route.method === 'POST' && route.path.startsWith('/api/v1/manage/'),
  );

  test('asks for a recent sign-in, whichever it is', () => {
    expect(commands.length).toBeGreaterThan(20);
    for (const { operationId, access } of commands) {
      expect(access?.recentAuthentication, operationId).toBe(true);
    }
  });

  test('takes a reason: only the replaced first charge and the check that moves no money do not', () => {
    const without = commands
      .map(({ operationId }) => operationId)
      .filter((id) => {
        const { required } = requestSchema(operation(id)) ?? {};
        return !((required as string[] | undefined) ?? []).includes('reason');
      });
    expect(without.sort()).toEqual(['capturePayment', 'evaluatePayoutEligibility']);
  });
});

describe('FIX-COM-002 Part 3 (P3-D10): each payout route is checked on its own key', () => {
  test('evaluate, release and the staff read name payout.evaluate, payout.release and payment.staff-read, with a recent sign-in on both commands', () => {
    const access = Object.fromEntries(
      commerceRoutes(stubCommerceRoutes()).map((route) => [route.operationId, route.access]),
    ) as Record<
      string,
      { permission?: { key?: string }; recentAuthentication?: boolean } | undefined
    >;
    expect(access.evaluatePayoutEligibility).toMatchObject({
      permission: { key: 'payout.evaluate' },
      recentAuthentication: true,
    });
    expect(access.releasePayout).toMatchObject({
      permission: { key: 'payout.release' },
      recentAuthentication: true,
    });
    // Part 10: a retry is a release asked again, on the same key
    expect(access.retryFailedPayout).toMatchObject({
      permission: { key: 'payout.release' },
      recentAuthentication: true,
    });
    // G-COM-005-9: so is a repeat
    expect(access.repeatPayoutRelease).toMatchObject({
      permission: { key: 'payout.release' },
      recentAuthentication: true,
    });
    // G-COM-002-11 (b): a repeat may create the account, so the key of the onboarding start
    expect(access.recoverPayeeAccount).toMatchObject({
      permission: { key: 'payee.onboard' },
      recentAuthentication: true,
    });
    // G-COM-002-9: moves no money, so the reconciler's key
    expect(access.recoverCustomerRecord).toMatchObject({
      permission: { key: 'payment.reconcile' },
      recentAuthentication: true,
    });
    expect(access.startPayoutAgain).toMatchObject({
      permission: { key: 'payout.release' },
      recentAuthentication: true,
    });
    expect(access.getPayoutAsStaff?.permission?.key).toBe('payment.staff-read');
    expect(access.getPayoutAsStaff?.recentAuthentication).not.toBe(true);
    // FIX-OPSW-008
    expect(access.listReconciliationItems?.permission?.key).toBe('payment.staff-read');
    expect(access.listReconciliationItems?.recentAuthentication).not.toBe(true);
    expect(access.getPayeeSetup?.permission?.key).toBe('payment.staff-read');
    expect(access.getPayeeSetup?.recentAuthentication).not.toBe(true);
  });
});

describe('FIX-COM-005 box 4: the staff decisions about a kept hold', () => {
  const paymentId = '6f9619ff-8b86-4d01-b42d-00c04fc964ff';
  const setUp = (onePersonMayDecide?: boolean) => {
    const asked: { readonly name: string; readonly input: Record<string, unknown> }[] = [];
    const record = (name: string, answer: unknown) => (_tx: unknown, input: never) => {
      asked.push({ name, input });
      return Promise.resolve(answer);
    };
    const routes = commerceRoutes({
      application: {
        commands: Object.fromEntries(
          ['freeKeptHold', 'proposeKeptHoldCharge', 'confirmKeptHoldCharge'].map((name) => [
            name,
            record(name, { data: {} }),
          ]),
        ),
        queries: {
          getKeptHoldOptions: (input: never) => record('getKeptHoldOptions', {})(null, input),
        },
      } as unknown as CommerceApplication,
      ...(onePersonMayDecide === undefined ? {} : { onePersonMayDecide }),
    });
    const run = (id: string, body?: Record<string, unknown>) =>
      routes
        .find((route) => route.operationId === id)
        ?.handle({
          params: { paymentId },
          actor: { kind: 'user', id: 'staff' },
          transaction: {},
          body: { expected_version: 1, reason: 'why', ...body },
          expectedVersion: 1,
          idempotency: { operationId: paymentId },
        } as unknown as ApiRequest);
    return { asked, run };
  };

  test.each([
    [undefined, false],
    [false, false],
    [true, true],
  ])('one person may do both steps only when the bootstrap says so: %s', async (set, allowed) => {
    const { asked, run } = setUp(set);
    await run('confirmKeptHoldCharge', { decision_id: paymentId });
    await run('getKeptHoldOptions');
    expect(asked.map(({ input }) => input.onePersonAllowed)).toEqual([allowed, allowed]);
  });

  test('the amount on the screen of the second person is handed on as it came, and only when it came', async () => {
    const { asked, run } = setUp();
    const amount = { amount_minor: 1_000, currency: 'USD' };
    for (const body of [{}, { amount }, { amount: null }]) {
      await run('confirmKeptHoldCharge', { decision_id: paymentId, ...body });
    }
    expect(asked.map(({ input }) => ('amount' in input ? input.amount : 'not sent'))).toEqual([
      'not sent',
      amount,
      null,
    ]);
  });

  test.each(['freeKeptHold', 'proposeKeptHoldCharge', 'confirmKeptHoldCharge'])(
    '%s refuses a field it does not know, so no request can say that one person is enough',
    async (id) => {
      const { asked, run } = setUp();
      await expect(run(id, { one_person_allowed: true })).rejects.toMatchObject({
        code: 'COMMERCE_REQUEST_INVALID',
      });
      expect(asked).toEqual([]);
    },
  );

  test('a hold that had ended already is answered at once: nothing was sent', async () => {
    expect(await setUp().run('freeKeptHold')).toMatchObject({ status: 200 });
  });
});

describe('FIX-OPSW-008: the filter of the open reconciliation items is closed', () => {
  const asked: unknown[] = [];
  const route = commerceRoutes({
    application: {
      queries: {
        listReconciliationItems: (status: unknown) => {
          asked.push(status);
          return Promise.resolve({ items: [], truncated: false });
        },
      },
    } as unknown as CommerceApplication,
  }).find((r) => r.operationId === 'listReconciliationItems');
  const get = (query: string) =>
    route?.handle({ params: {}, query: new URLSearchParams(query) } as unknown as ApiRequest);

  test('one status reaches the query; a missing or repeated one never reads as OPEN', async () => {
    await get('status=OPEN');
    await get('');
    await get('status=OPEN&status=OPEN');
    expect(asked).toEqual(['OPEN', null, null]);
  });

  test('an unknown parameter is refused', async () => {
    asked.length = 0;
    await expect(get('status=OPEN&payment_id=x')).rejects.toMatchObject({
      code: 'COMMERCE_REQUEST_INVALID',
    });
    expect(asked).toEqual([]);
  });
});

describe('FIX-COM-002 review NOTE and M1: the authorize allow-list and the replay advance', () => {
  const advances: unknown[][] = [];
  const asked: unknown[] = [];
  const application = {
    commands: {
      authorizePayment: (_tx: unknown, input: unknown) => {
        asked.push(input);
        return Promise.resolve({ outcome: 'changed', aggregateId: 'x', data: {} });
      },
      reconcilePayment: (_tx: unknown, input: unknown) => {
        asked.push(input);
        return Promise.resolve({ outcome: 'changed', aggregateId: 'x', data: {} });
      },
    },
    queries: {},
    providerCalls: {
      advance: (...args: unknown[]) => {
        advances.push(args);
        return Promise.resolve({ kind: 'RESOLVED', resolution: 'APPLIED' });
      },
    },
    transitionSink: { record: () => Promise.resolve() },
  } as unknown as Parameters<typeof commerceRoutes>[0] extends infer O
    ? O extends { application: infer A }
      ? A
      : never
    : never;
  const routes = commerceRoutes({ application });
  const byId = (id: string) => {
    const found = routes.find((r) => r.operationId === id);
    if (found === undefined) throw new Error(id);
    return found;
  };
  const PAYMENT = '00000000-0000-4000-8000-000000000001';
  const OPERATION = '00000000-0000-4000-8000-000000000002';
  const USER = '00000000-0000-4000-8000-000000000003';
  const request = (body: unknown) =>
    ({
      params: { paymentId: PAYMENT },
      body,
      actor: { kind: 'user', id: USER },
      transaction: {},
      expectedVersion: 1,
      afterCommit: () => undefined,
    }) as never;

  test('the authorize body allow-list itself refuses an amount, before any command runs', async () => {
    await expect(
      byId('authorizePaymentV2').handle(
        request({
          expected_version: 1,
          scope_version_id: OPERATION,
          payment_method_reference: 'pm_1',
          amount: { amount_minor: 1, currency: 'USD' },
        }),
      ),
    ).rejects.toMatchObject({ code: 'COMMERCE_REQUEST_INVALID', details: { fields: ['amount'] } });
    expect(asked).toEqual([]);
  });

  test('G-COM-005-33: a hold is never asked for without the scope that the person saw', async () => {
    for (const id of ['authorizePaymentV2', 'adjustAuthorizationV2']) {
      await expect(byId(id).handle(request({ expected_version: 1 })), id).rejects.toMatchObject({
        code: 'COMMERCE_REQUEST_INVALID',
        details: { fields: ['scope_version_id'] },
      });
    }
    expect(asked).toEqual([]);
    // version 1 cannot say it: the command is told that nothing was seen, and refuses that itself
    await byId('authorizePayment').handle(
      request({ expected_version: 1, payment_method_reference: 'pm_1' }),
    );
    expect(asked).toEqual([expect.objectContaining({ scopeVersionId: null })]);
    asked.length = 0;
  });

  test('a replayed authorize re-runs the advance of its stored intent with the method reference of its body', async () => {
    const route = byId('authorizePaymentV2');
    expect(route.afterReplay).toBeDefined();
    await route.afterReplay?.(request({ expected_version: 1, payment_method_reference: 'pm_1' }), {
      payment: {},
      request: { operation_id: OPERATION, status: 'WAITING' },
    });
    expect(advances.at(-1)).toEqual([
      { operationId: OPERATION, read: false, paymentMethodReference: 'pm_1' },
      { noResend: true },
    ]);
  });

  test('G-COM-005-13: reconcilePayment hands on the read a person confirms, and only when it is named', async () => {
    const body = { expected_version: 1, operation_id: OPERATION, action: 'CONFIRM', reason: 'r' };
    asked.length = 0;
    await byId('reconcilePayment').handle(request({ ...body, provider_read_id: USER }));
    await byId('reconcilePayment').handle(request(body));
    expect(asked[0]).toMatchObject({ operationId: OPERATION, providerReadId: USER });
    expect(asked[1]).not.toHaveProperty('providerReadId');
  });

  test('a replayed READ re-runs a read advance by the same person; a replay naming no intent does nothing', async () => {
    const route = byId('reconcilePayment');
    await route.afterReplay?.(request({}), { payment: {}, request: { operation_id: OPERATION } });
    expect(advances.at(-1)).toEqual([
      { operationId: OPERATION, read: true },
      { resolverUserId: USER },
    ]);
    const before = advances.length;
    await route.afterReplay?.(request({}), { payment: {}, result: 'APPLIED' });
    expect(advances).toHaveLength(before);
    expect(byId('getPayment').afterReplay).toBeUndefined();
    expect(byId('createPayment').afterReplay).toBeUndefined();
  });
});

describe('G-COM-002-7: whether the company can be paid is asked before a hold', () => {
  const PAYEE_NOT_READY = 'COMMERCE_PAYEE_NOT_READY';
  // both hold requests name the scope the payer saw; the retired first versions hold nothing, so they ask nothing
  const HOLDS = ['adjustAuthorizationV2', 'authorizePaymentV2'];

  test('by the two requests that can make a hold, and by neither retired one', async () => {
    const questions: unknown[] = [];
    const stub = stubCommerceRoutes();
    const routes = commerceRoutes({
      ...stub,
      application: {
        ...stub.application,
        payeeStatus: {
          askBeforeFirstHold: (input: unknown) => {
            questions.push(input);
            return Promise.resolve();
          },
        },
      } as unknown as typeof stub.application,
    });
    const paymentId = '00000000-0000-4000-8000-000000000001';
    const userId = '00000000-0000-4000-8000-000000000003';
    const request = {
      params: { paymentId },
      actor: { kind: 'user', id: userId },
    } as never;
    for (const id of HOLDS) {
      questions.length = 0;
      const route = routes.find((one) => one.operationId === id);
      expect(route?.beforeTransaction, id).toBeDefined();
      await route?.beforeTransaction?.(request);
      expect(questions, id).toMatchObject([{ actor: { userId }, paymentId }]);
      expect(route?.errors, id).toContainEqual(expect.objectContaining({ code: PAYEE_NOT_READY }));
    }
    for (const id of ['authorizePayment', 'adjustAuthorization']) {
      const route = routes.find((one) => one.operationId === id);
      expect(route, id).toBeDefined();
      expect(route?.beforeTransaction, id).toBeUndefined();
    }
  });
});

describe('review round 2, B2: exactly the six provider commands re-run their advance on a replay', () => {
  test('the afterReplay set is pinned', () => {
    const declaring = commerceRoutes(stubCommerceRoutes())
      .filter((route) => route.afterReplay !== undefined)
      .map((route) => route.operationId)
      .sort();
    expect(declaring).toEqual([
      'adjustAuthorization',
      'adjustAuthorizationV2',
      'authorizePayment',
      'authorizePaymentV2',
      'capturePayment',
      'capturePaymentV2',
      // G-COM-005-9: a replayed check reads again and sends nothing
      'checkCaptureAgain',
      // FIX-COM-005 box 4: the decided charge's call and the release's call, never re-sent on a replay
      'confirmKeptHoldCharge',
      'freeKeptHold',
      'reconcilePayment',
      // FIX-COM-002 Part 8: a replayed READ reads again and sends nothing
      'reconcilePayout',
      'refundPayment',
      // FIX-COM-002 Part 3 (P3-D7): the release's createPayout call, never re-sent on a replay
      'releasePayout',
      // G-COM-005-9: the repeat's createPayout call, never re-sent on a replay
      'repeatPayoutRelease',
      // FIX-COM-005: the second try's capture call, never re-sent on a replay
      'retryDeclinedCapture',
      // FIX-COM-005: the new refund's call, never re-sent on a replay
      'retryDeclinedRefund',
      // FIX-COM-002 Part 10: the retry's createPayout call, never re-sent on a replay
      'retryFailedPayout',
      // G-COM-005-9: the new request's createPayout call, never re-sent on a replay
      'startPayoutAgain',
    ]);
  });
});

describe('FIX-COM-002 Part 3: the release asks the provider only after its commit, never on its own', () => {
  const advances: unknown[][] = [];
  const checks: unknown[][] = [];
  const committed: (() => Promise<void>)[] = [];
  const OPERATION = '00000000-0000-4000-8000-000000000012';
  const PAYMENT = '00000000-0000-4000-8000-000000000014';
  const application = {
    commands: {
      releasePayout: () =>
        Promise.resolve({
          outcome: 'changed',
          aggregateId: 'x',
          data: { payout: {}, request: { operation_id: OPERATION, status: 'WAITING' } },
          followUp: { operationId: OPERATION },
        }),
      repeatPayoutRelease: () =>
        Promise.resolve({
          outcome: 'changed',
          aggregateId: 'x',
          data: { payout: {}, request: { operation_id: OPERATION, status: 'WAITING' } },
          followUp: { operationId: OPERATION },
        }),
      retryFailedPayout: () =>
        Promise.resolve({
          outcome: 'changed',
          aggregateId: 'x',
          data: { payout: {}, request: { operation_id: OPERATION, status: 'WAITING' } },
          followUp: { operationId: OPERATION },
        }),
      checkCaptureAgain: () =>
        Promise.resolve({
          outcome: 'unchanged',
          aggregateId: 'x',
          data: { payment: {}, request: { payment_capture_id: OPERATION, status: 'WAITING' } },
          followUp: { paymentId: PAYMENT, paymentCaptureId: OPERATION },
        }),
      evaluatePayoutEligibility: () =>
        Promise.resolve({ outcome: 'changed', aggregateId: 'x', data: { payout: {} } }),
      reconcilePayout: (_tx: unknown, input: { readonly action: unknown }) =>
        Promise.resolve(
          input.action === 'READ'
            ? {
                outcome: 'unchanged',
                aggregateId: 'x',
                data: { payout: {}, request: { operation_id: OPERATION, status: 'WAITING' } },
                followUp: { operationId: OPERATION, read: true },
              }
            : { outcome: 'changed', aggregateId: 'x', data: { payout: {}, result: 'APPLIED' } },
        ),
    },
    queries: {},
    providerCalls: { advance: () => Promise.reject(new Error('not a payment call')) },
    captureChecks: {
      run: (...args: unknown[]) => {
        checks.push(args);
        return Promise.resolve('created');
      },
    },
    payoutCalls: {
      advance: (...args: unknown[]) => {
        advances.push(args);
        return Promise.resolve({ kind: 'WAITING', reason: 'PENDING' });
      },
    },
    transitionSink: { record: () => Promise.resolve() },
  } as never;
  const routes = commerceRoutes({ application });
  const byId = (id: string) => {
    const found = routes.find((r) => r.operationId === id);
    if (found === undefined) throw new Error(id);
    return found;
  };
  const request = (body: unknown) =>
    ({
      params: { payoutId: '00000000-0000-4000-8000-000000000011', paymentId: PAYMENT },
      body,
      actor: { kind: 'user', id: '00000000-0000-4000-8000-000000000013' },
      transaction: {},
      expectedVersion: 3,
      afterCommit: (step: () => Promise<void>) => committed.push(step),
    }) as never;

  test('the release answers 202 and its call is an after-commit step, not run in the handler', async () => {
    const response = await byId('releasePayout').handle(
      request({ expected_version: 3, reason: 'released by a person' }),
    );
    expect(response.status).toBe(202);
    expect(advances).toEqual([]);
    expect(committed).toHaveLength(1);
    await committed[0]?.();
    expect(advances).toEqual([[{ operationId: OPERATION }]]);
  });

  test('a capture check answers 202 and reads only after its commit; a replay reads again for the same person', async () => {
    const route = byId('checkCaptureAgain');
    const before = committed.length;
    const response = await route.handle(request({ expected_version: 3, reason: 'looked again' }));
    expect(response.status).toBe(202);
    expect(checks).toEqual([]);
    expect(committed).toHaveLength(before + 1);
    await committed.at(-1)?.();
    const one = [
      { paymentId: PAYMENT, paymentCaptureId: OPERATION },
      '00000000-0000-4000-8000-000000000013',
    ];
    expect(checks).toEqual([one]);
    await route.afterReplay?.(request({}), { request: { payment_capture_id: OPERATION } });
    expect(checks).toEqual([one, one]);
    await route.afterReplay?.(request({}), { payment: {} });
    expect(checks).toHaveLength(2);
    await expect(
      route.handle(request({ expected_version: 3, reason: 'r', amount: 1 })),
    ).rejects.toMatchObject({ code: 'COMMERCE_REQUEST_INVALID', details: { fields: ['amount'] } });
  });

  test('the evaluation asks no provider and registers no after-commit step', async () => {
    const before = committed.length;
    const response = await byId('evaluatePayoutEligibility').handle(
      request({ expected_version: 3 }),
    );
    expect(response.status).toBe(200);
    expect(committed).toHaveLength(before);
    expect(byId('evaluatePayoutEligibility').afterReplay).toBeUndefined();
  });

  test('a replayed release re-runs its advance with noResend; a body field outside the allow-list is refused', async () => {
    await byId('releasePayout').afterReplay?.(request({}), {
      payout: {},
      request: { operation_id: OPERATION, status: 'WAITING' },
    });
    expect(advances.at(-1)).toEqual([{ operationId: OPERATION }, { noResend: true }]);
    await expect(
      byId('releasePayout').handle(
        request({ expected_version: 3, reason: 'r', amount: { amount_minor: 1, currency: 'USD' } }),
      ),
    ).rejects.toMatchObject({ code: 'COMMERCE_REQUEST_INVALID', details: { fields: ['amount'] } });
  });

  test('Part 10: a retry answers 202, asks the provider only after its commit, and a replay never re-sends', async () => {
    const before = committed.length;
    const response = await byId('retryFailedPayout').handle(
      request({ expected_version: 3, reason: 'bank details corrected' }),
    );
    expect(response.status).toBe(202);
    expect(committed).toHaveLength(before + 1);
    advances.length = 0;
    await committed.at(-1)?.();
    expect(advances).toEqual([[{ operationId: OPERATION }]]);
    await byId('retryFailedPayout').afterReplay?.(request({}), {
      payout: {},
      request: { operation_id: OPERATION, status: 'WAITING' },
    });
    expect(advances.at(-1)).toEqual([{ operationId: OPERATION }, { noResend: true }]);
    await expect(
      byId('retryFailedPayout').handle(
        request({ expected_version: 3, reason: 'r', amount: { amount_minor: 1, currency: 'USD' } }),
      ),
    ).rejects.toMatchObject({ code: 'COMMERCE_REQUEST_INVALID', details: { fields: ['amount'] } });
  });

  test('G-COM-005-9: a repeat answers 202, asks the provider only after its commit, and a replay never re-sends', async () => {
    const before = committed.length;
    const response = await byId('repeatPayoutRelease').handle(
      request({ expected_version: 3, reason: 'the provider was busy' }),
    );
    expect(response.status).toBe(202);
    expect(committed).toHaveLength(before + 1);
    advances.length = 0;
    await committed.at(-1)?.();
    expect(advances).toEqual([[{ operationId: OPERATION }]]);
    await byId('repeatPayoutRelease').afterReplay?.(request({}), {
      payout: {},
      request: { operation_id: OPERATION, status: 'WAITING' },
    });
    expect(advances.at(-1)).toEqual([{ operationId: OPERATION }, { noResend: true }]);
    await expect(
      byId('repeatPayoutRelease').handle(
        request({ expected_version: 3, reason: 'r', amount: { amount_minor: 1, currency: 'USD' } }),
      ),
    ).rejects.toMatchObject({ code: 'COMMERCE_REQUEST_INVALID', details: { fields: ['amount'] } });
  });

  test('Part 8: a payout READ answers 202 and reads after the commit under the person; CONFIRM answers 200 with no step; a replay reads again', async () => {
    const USER = '00000000-0000-4000-8000-000000000013';
    const body = { expected_version: 3, operation_id: OPERATION, reason: 'looked at it' };
    const before = committed.length;
    const read = await byId('reconcilePayout').handle(request({ ...body, action: 'READ' }));
    expect(read.status).toBe(202);
    expect(committed).toHaveLength(before + 1);
    await committed.at(-1)?.();
    expect(advances.at(-1)).toEqual([
      { operationId: OPERATION, read: true },
      { resolverUserId: USER },
    ]);
    const confirm = await byId('reconcilePayout').handle(
      request({ ...body, action: 'CONFIRM', provider_read_id: OPERATION }),
    );
    expect(confirm.status).toBe(200);
    expect(committed).toHaveLength(before + 1);
    await byId('reconcilePayout').afterReplay?.(request({}), {
      payout: {},
      request: { operation_id: OPERATION, status: 'WAITING' },
    });
    expect(advances.at(-1)).toEqual([
      { operationId: OPERATION, read: true },
      { resolverUserId: USER },
    ]);
    // a replayed CONFIRM names no request: nothing runs
    const count = advances.length;
    await byId('reconcilePayout').afterReplay?.(request({}), { payout: {}, result: 'APPLIED' });
    expect(advances).toHaveLength(count);
  });
});

describe("G-COM-005-5: the check of a payment's disputes asks the provider only after its commit", () => {
  const FOLLOW_UP = { paymentId: 'p', askedByUserId: 'u' };
  const ran: unknown[] = [];
  const inputs: unknown[] = [];
  const committed: (() => Promise<void>)[] = [];
  const route = commerceRoutes({
    application: {
      commands: {
        checkPaymentDisputes: (_tx: unknown, input: unknown) => {
          inputs.push(input);
          return Promise.resolve({
            outcome: 'unchanged',
            aggregateId: 'p',
            data: { payment: {} },
            checkFollowUp: FOLLOW_UP,
          });
        },
      },
      queries: {},
      providerCalls: {},
      payoutCalls: {},
      disputeChecks: {
        run: (followUp: unknown) => {
          ran.push(followUp);
          return Promise.resolve('ALL_WON');
        },
      },
    } as never,
  }).find((r) => r.operationId === 'checkPaymentDisputes');
  const request = (body: unknown, afterCommit?: (step: () => Promise<void>) => void) =>
    ({
      params: { paymentId: '00000000-0000-4000-8000-000000000011' },
      body,
      actor: { kind: 'user', id: '00000000-0000-4000-8000-000000000013' },
      transaction: {},
      expectedVersion: 3,
      afterCommit,
    }) as never;
  const keep = (step: () => Promise<void>) => void committed.push(step);

  test('202; the read is an after-commit step; the finding is not in the answer; a replay reads nothing', async () => {
    const response = await route?.handle(
      request({ expected_version: 3, reason: 'both won' }, keep),
    );
    expect(response?.status).toBe(202);
    expect(JSON.stringify(response)).not.toContain('ALL_WON');
    expect(inputs).toEqual([expect.objectContaining({ expectedVersion: 3, reason: 'both won' })]);
    expect(ran).toEqual([]);
    expect(committed).toHaveLength(1);
    await committed[0]?.();
    expect(ran).toEqual([FOLLOW_UP]);
    expect(route?.afterReplay).toBeUndefined();
  });

  test('a field outside the allow-list is refused, so nobody can send a finding', async () => {
    const before = inputs.length;
    await expect(
      route?.handle(request({ expected_version: 3, reason: 'r', finding: 'ALL_WON' }, keep)),
    ).rejects.toMatchObject({ code: 'COMMERCE_REQUEST_INVALID', details: { fields: ['finding'] } });
    expect(inputs).toHaveLength(before);
  });

  test('without an after-commit step the request fails instead of losing the read', async () => {
    await expect(route?.handle(request({ expected_version: 3, reason: 'r' }))).rejects.toThrow(
      'afterCommit',
    );
  });
});

describe('FIX-TECH-013: the earnings route (plan D-2 to D-4)', () => {
  const COMPANY = '00000000-0000-4000-8000-0000000000c1';
  const USER = '00000000-0000-4000-8000-0000000000a1';
  const asked: unknown[][] = [];
  const known = new Set([COMPANY]);
  const application = {
    commands: {},
    queries: {
      getTechnicianEarnings: (...args: unknown[]) => {
        asked.push(args);
        return Promise.resolve({ contractor_id: COMPANY, as_of: 'x', has_more: false, jobs: [] });
      },
    },
    providerCalls: {},
    payoutCalls: {},
  } as never;
  const route = commerceRoutes({
    application,
    contractorExists: (id) => Promise.resolve(known.has(id)),
  }).find((r) => r.operationId === 'getMyEarnings');
  if (route === undefined) throw new Error('getMyEarnings is not mounted');
  const request = (contractorId: string) =>
    ({ params: { contractorId }, actor: { kind: 'user', id: USER } }) as never;

  test('a GET on its own technician key, the technician session age, decided in the path company', async () => {
    expect(route.method).toBe('GET');
    expect(route.path).toBe('/api/v1/technician/contractors/:contractorId/earnings');
    expect(route.access?.permission.key).toBe('technician.self.earnings.read');
    expect(route.access?.sessionAge).toBe('technician');
    expect(route.access?.recentAuthentication ?? false).toBe(false);
    const organization = route.access?.organization;
    expect(await organization?.(request(COMPANY))).toBe(COMPANY);
    // an unknown company is the organization of nobody (the Authorizer denies)
    expect(await organization?.(request('00000000-0000-4000-8000-0000000000c2'))).toBeUndefined();
    // no Supply composed: nobody's company
    const bare = commerceRoutes({ application }).find((r) => r.operationId === 'getMyEarnings');
    expect(await bare?.access?.organization?.(request(COMPANY))).toBeUndefined();
  });

  test('the query is asked for the authenticated caller and the path company only', async () => {
    await route.handle(request(COMPANY));
    expect(asked.at(-1)).toEqual([{ userId: USER }, COMPANY]);
    await expect(route.handle(request('not-a-uuid'))).rejects.toMatchObject({
      code: 'COMMERCE_REQUEST_INVALID',
    });
  });

  test('the published answer names no amount, fee, share, currency, payment or reference (OD-W6-20 A)', () => {
    const names = responseSchemas(operation('getMyEarnings')).flatMap((schema) =>
      propertyNames(schema),
    );
    expect(
      names.filter((name) =>
        /amount|minor|currency|fee|share|payment|payee|reference|payout_id/i.test(name),
      ),
    ).toEqual([]);
  });
});

describe('G-COM-002-1 (plan D-2, D-5, D-6, D-11): the payer card entry route', () => {
  const prepared: unknown[] = [];
  const application = {
    commands: {},
    queries: {},
    providerCalls: {},
    paymentEntry: {
      prepare: (input: unknown) => {
        prepared.push(input);
        return Promise.resolve({
          payment_id: PAYMENT_ID,
          provider: 'scripted',
          entry: {
            kind: 'PROVIDER_HOSTED_FIELDS',
            handle: 'seti_1_secret_test',
            provider_account: 'acct_1',
            client_key: 'pk_test_1',
            url: null,
            valid_until: '2026-12-01T10:00:00.000Z',
          },
        });
      },
    },
    transitionSink: { record: () => Promise.resolve() },
  } as unknown as Parameters<typeof commerceRoutes>[0] extends infer O
    ? O extends { application: infer A }
      ? A
      : never
    : never;
  const PAYMENT_ID = '00000000-0000-4000-8000-0000000000e1';
  const USER = '00000000-0000-4000-8000-0000000000e2';
  const route = (() => {
    const found = commerceRoutes({ application }).find(
      (r) => r.operationId === 'preparePaymentEntry',
    );
    if (found === undefined) throw new Error('no preparePaymentEntry');
    return found;
  })();
  const signal = new AbortController().signal;
  const request = (body: unknown) =>
    ({
      params: { paymentId: PAYMENT_ID },
      body,
      actor: { kind: 'user', id: USER },
      signal,
    }) as never;

  test('a POST with no request transaction and no idempotency record, on payment.authorize with a recent sign-in, the payer resource', () => {
    expect(route).toMatchObject({
      method: 'POST',
      path: '/api/v1/payments/:paymentId/payment-entry',
      idempotency: 'none',
      concurrency: 'none',
      serializationRetries: 0,
      body: 'json',
    });
    expect(route.afterReplay).toBeUndefined();
    expect(route.access?.permission.key).toBe('payment.authorize');
    expect(route.access?.recentAuthentication).toBe(true);
    expect(route.access?.requiredFactors).toBeUndefined();
  });

  test('the command takes the authenticated payer, the path id and the request deadline; the body is closed', async () => {
    const answered = await route.handle(request({}));
    expect(answered).toMatchObject({ status: 201 });
    expect(prepared).toEqual([
      { actor: { type: 'user', userId: USER }, paymentId: PAYMENT_ID, cancellation: signal },
    ]);
    await expect(route.handle(request({ payment_method: 'x' }))).rejects.toMatchObject({
      code: 'COMMERCE_REQUEST_INVALID',
      details: { fields: ['payment_method'] },
    });
    expect(prepared).toHaveLength(1);
  });

  test('the published answer is exactly the entry: no customer reference, entry reference or key', () => {
    const op = operation('preparePaymentEntry');
    expect(op.parameters as { name: string }[]).not.toContainEqual(
      expect.objectContaining({ name: 'Idempotency-Key' }),
    );
    const data = responseSchemas(op).map(
      (schema) => (resolve(schema).properties as { data: Schema }).data,
    );
    const names = data.flatMap((schema) => propertyNames(schema));
    expect([...new Set(names)].sort()).toEqual(
      [
        'client_key',
        'entry',
        'handle',
        'kind',
        'payment_id',
        'provider',
        'provider_account',
        'url',
        'valid_until',
      ].sort(),
    );
    // FIX-HO-013 P2-1: the one key answered is the provider's public browser key
    const entry = names.filter((n) => /reference|customer|secret|key$/i.test(n));
    expect(entry).toEqual(['client_key']);
  });
});

describe('FIX-COM-002 Part 11: startPayeeOnboarding (owner decision 2026-12-02)', () => {
  const started: unknown[] = [];
  const COMPANY = '00000000-0000-4000-8000-0000000000f1';
  const USER = '00000000-0000-4000-8000-0000000000f2';
  const application = {
    commands: {},
    queries: {},
    payeeOnboarding: {
      start: (input: unknown) => {
        started.push(input);
        return Promise.resolve({
          payee_organization_id: COMPANY,
          provider: 'scripted',
          onboarding: { url: 'https://provider.example/onboard/1', valid_until: 'x' },
        });
      },
    },
  } as unknown as Parameters<typeof commerceRoutes>[0] extends infer O
    ? O extends { application: infer A }
      ? A
      : never
    : never;
  const route = (() => {
    const found = commerceRoutes({ application }).find(
      (r) => r.operationId === 'startPayeeOnboarding',
    );
    if (found === undefined) throw new Error('no startPayeeOnboarding');
    return found;
  })();
  const signal = new AbortController().signal;
  const request = (body: unknown, organizationId = COMPANY) =>
    ({
      params: { organizationId },
      body,
      actor: { kind: 'user', id: USER },
      signal,
    }) as never;

  test('a staff POST with no request transaction and no idempotency record, on payee.onboard with two factors and a recent sign-in', () => {
    expect(route).toMatchObject({
      method: 'POST',
      path: '/api/v1/manage/payees/:organizationId/onboarding',
      idempotency: 'none',
      concurrency: 'none',
      serializationRetries: 0,
      body: 'json',
    });
    expect(route.afterReplay).toBeUndefined();
    expect(route.access?.permission.key).toBe('payee.onboard');
    expect(route.access?.recentAuthentication).toBe(true);
    expect(route.access?.requiredFactors).toBe('multi');
  });

  test('the command takes the authenticated staff member, the path company, the reason and the deadline; the body is closed', async () => {
    const answered = await route.handle(request({ reason: 'company asked to be paid' }));
    expect(answered).toMatchObject({ status: 201 });
    expect(started).toEqual([
      {
        actor: { type: 'user', userId: USER },
        payeeOrganizationId: COMPANY,
        reason: 'company asked to be paid',
        cancellation: signal,
      },
    ]);
    await expect(route.handle(request({ reason: 'r', country: 'US' }))).rejects.toMatchObject({
      code: 'COMMERCE_REQUEST_INVALID',
      details: { fields: ['country'] },
    });
    await expect(route.handle(request({ reason: 'r' }, 'not-a-uuid'))).rejects.toMatchObject({
      code: 'COMMERCE_REQUEST_INVALID',
      details: { fields: ['organization_id'] },
    });
    expect(started).toHaveLength(1);
  });

  test('the published answer is the company, the provider label and the hosted address: no reference or key', () => {
    const op = operation('startPayeeOnboarding');
    expect(op.parameters as { name: string }[]).not.toContainEqual(
      expect.objectContaining({ name: 'Idempotency-Key' }),
    );
    const data = responseSchemas(op).map(
      (schema) => (resolve(schema).properties as { data: Schema }).data,
    );
    const names = data.flatMap((schema) => propertyNames(schema));
    expect([...new Set(names)].sort()).toEqual(
      ['onboarding', 'payee_organization_id', 'provider', 'url', 'valid_until'].sort(),
    );
    expect(names.filter((n) => /reference|account|secret|key$/i.test(n))).toEqual([]);
  });
});

describe('FIX-OPSW-008: getPayeeSetup', () => {
  test('the staff member and the path company are handed on; the published answer is the company and a state', async () => {
    const [COMPANY, USER] = [
      '00000000-0000-4000-8000-0000000000f3',
      '00000000-0000-4000-8000-0000000000f4',
    ];
    const asked: unknown[] = [];
    const route = commerceRoutes({
      application: {
        commands: {},
        queries: {},
        payeeOnboarding: {
          read: (input: unknown) => {
            asked.push(input);
            return Promise.resolve({
              payee_organization_id: COMPANY,
              state: 'NOT_STARTED',
              addresses_available: true,
            });
          },
        },
      } as never,
    }).find((r) => r.operationId === 'getPayeeSetup');
    if (route === undefined) throw new Error('getPayeeSetup is not mounted');
    const request = (organizationId: string) =>
      ({ params: { organizationId }, actor: { kind: 'user', id: USER } }) as never;
    expect(await route.handle(request(COMPANY))).toMatchObject({ status: 200 });
    expect(asked).toEqual([
      { actor: { type: 'user', userId: USER }, payeeOrganizationId: COMPANY },
    ]);
    await expect(route.handle(request('not-a-uuid'))).rejects.toMatchObject({
      code: 'COMMERCE_REQUEST_INVALID',
      details: { fields: ['organization_id'] },
    });
    const names = responseSchemas(operation('getPayeeSetup')).flatMap((schema) =>
      propertyNames((resolve(schema).properties as { data: Schema }).data),
    );
    expect([...new Set(names)].sort()).toEqual([
      'addresses_available',
      'payee_organization_id',
      'state',
    ]);
  });
});

describe('G-COM-002-11: renewPayeeOnboardingAddress (part a)', () => {
  const COMPANY = '00000000-0000-4000-8000-0000000000f1';
  const USER = '00000000-0000-4000-8000-0000000000f2';
  const asked: unknown[] = [];
  let refusal: AppError | undefined;
  const route = commerceRoutes({
    application: {
      commands: {},
      queries: {},
      payeeOnboarding: {
        renewAddress: (input: unknown) => {
          asked.push(input);
          if (refusal !== undefined) return Promise.reject(refusal);
          return Promise.resolve({ payee_organization_id: COMPANY });
        },
      },
    } as never,
  }).find((r) => r.operationId === 'renewPayeeOnboardingAddress');
  if (route === undefined) throw new Error('renewPayeeOnboardingAddress is not mounted');
  const signal = new AbortController().signal;
  const request = (body: unknown, organizationId = COMPANY) =>
    ({ params: { organizationId }, body, actor: { kind: 'user', id: USER }, signal }) as never;

  test('no request transaction and no idempotency record, on payee.onboard with two factors and a recent sign-in', () => {
    expect(route).toMatchObject({
      method: 'POST',
      path: '/api/v1/manage/payees/:organizationId/onboarding-address',
      idempotency: 'none',
      concurrency: 'none',
      serializationRetries: 0,
      body: 'json',
    });
    expect(route.afterReplay).toBeUndefined();
    expect(route.access?.permission.key).toBe('payee.onboard');
    expect(route.access?.recentAuthentication).toBe(true);
    expect(route.access?.requiredFactors).toBe('multi');
  });

  test('the staff member, the path company, the reason and the deadline; the body is closed', async () => {
    expect(await route.handle(request({ reason: 'ran out' }))).toMatchObject({ status: 201 });
    expect(asked).toEqual([
      {
        actor: { type: 'user', userId: USER },
        payeeOrganizationId: COMPANY,
        reason: 'ran out',
        cancellation: signal,
      },
    ]);
    for (const [body, company, field] of [
      [{ reason: 'r', url: 'x' }, COMPANY, 'url'],
      [{ reason: 'r' }, 'not-a-uuid', 'organization_id'],
    ] as const) {
      await expect(route.handle(request(body, company))).rejects.toMatchObject({
        code: 'COMMERCE_REQUEST_INVALID',
        details: { fields: [field] },
      });
    }
    expect(asked).toHaveLength(1);
  });

  test('a member of the company is answered like anyone the server denies: AUTH_FORBIDDEN', async () => {
    const notPermitted = COMMERCE_RULE_ERRORS.find(
      (e) => e.code === 'COMMERCE_ACTOR_NOT_PERMITTED',
    );
    if (notPermitted === undefined) throw new Error('no such error');
    refusal = new AppError(notPermitted);
    await expect(route.handle(request({ reason: 'ran out' }))).rejects.toMatchObject({
      code: 'AUTH_FORBIDDEN',
      status: 403,
    });
    refusal = undefined;
  });

  test('the published answer is the company and the address: no reference or key', () => {
    const op = operation('renewPayeeOnboardingAddress');
    const names = responseSchemas(op).flatMap((schema) =>
      propertyNames((resolve(schema).properties as { data: Schema }).data),
    );
    expect([...new Set(names)].sort()).toEqual(
      ['onboarding', 'payee_organization_id', 'url', 'valid_until'].sort(),
    );
  });
});

describe('G-COM-002-9: recoverCustomerRecord (ADR-0019, amendment 2026-12-24, part B)', () => {
  const PAYMENT = '00000000-0000-4000-8000-0000000000e1';
  const ITEM = '00000000-0000-4000-8000-0000000000e2';
  const USER = '00000000-0000-4000-8000-0000000000e3';
  const asked: unknown[] = [];
  const route = commerceRoutes({
    application: {
      commands: {},
      queries: {},
      customerRecords: {
        recover: (input: unknown) => {
          asked.push(input);
          return Promise.resolve({ result: 'NONE' });
        },
      },
    } as never,
  }).find((r) => r.operationId === 'recoverCustomerRecord');
  if (route === undefined) throw new Error('recoverCustomerRecord is not mounted');
  const signal = new AbortController().signal;
  const request = (body: unknown, reconciliationItemId = ITEM) =>
    ({
      params: { paymentId: PAYMENT, reconciliationItemId },
      body,
      expectedVersion: 1,
      actor: { kind: 'user', id: USER },
      signal,
    }) as never;

  test('no request transaction and no idempotency record, on payment.reconcile with two factors and a recent sign-in', () => {
    expect(route).toMatchObject({
      method: 'POST',
      idempotency: 'none',
      concurrency: 'expected-version',
    });
    expect(route.access?.permission.key).toBe('payment.reconcile');
    expect(route.access?.recentAuthentication).toBe(true);
    expect(route.access?.requiredFactors).toBe('multi');
  });

  test('the command takes the signed-in person, the ids of the path, the body and the deadline; the body is closed', async () => {
    const body = {
      expected_version: 1,
      action: 'CONFIRM',
      reason: 'seen',
      provider_created_at: '2026-12-24T10:00:00.000Z',
    };
    expect(await route.handle(request(body))).toMatchObject({ status: 200 });
    expect(asked).toEqual([
      {
        actor: { type: 'user', userId: USER },
        paymentId: PAYMENT,
        reconciliationItemId: ITEM,
        expectedVersion: 1,
        action: 'CONFIRM',
        reason: 'seen',
        providerCreatedAt: '2026-12-24T10:00:00.000Z',
        cancellation: signal,
      },
    ]);
    await expect(
      route.handle(request({ ...body, customer_reference: 'cus_1' })),
    ).rejects.toMatchObject({ details: { fields: ['customer_reference'] } });
    await expect(route.handle(request(body, 'not-a-uuid'))).rejects.toMatchObject({
      details: { fields: ['reconciliation_item_id'] },
    });
    expect(asked).toHaveLength(1);
  });

  test('the published answer carries no provider reference', () => {
    const names = responseSchemas(operation('recoverCustomerRecord')).flatMap((schema) =>
      propertyNames((resolve(schema).properties as { data: Schema }).data),
    );
    expect([...new Set(names)].sort()).toEqual([
      'payment_id',
      'provider_created_at',
      'reconciliation_item_id',
      'result',
    ]);
  });
});

describe('G-COM-002-11: recoverPayeeAccount (ADR-0019, amendment 2026-12-24, part B)', () => {
  const ITEM = '00000000-0000-4000-8000-0000000000e2';
  const USER = '00000000-0000-4000-8000-0000000000e3';
  const asked: unknown[] = [];
  const route = commerceRoutes({
    application: {
      commands: {},
      queries: {},
      payeeAccounts: {
        recover: (input: unknown) => {
          asked.push(input);
          return Promise.resolve({ result: 'NONE' });
        },
      },
    } as never,
  }).find((r) => r.operationId === 'recoverPayeeAccount');
  if (route === undefined) throw new Error('recoverPayeeAccount is not mounted');
  const signal = new AbortController().signal;

  test('no request transaction and no idempotency record, on the key of the onboarding start with two factors and a recent sign-in', () => {
    expect(route).toMatchObject({
      method: 'POST',
      idempotency: 'none',
      concurrency: 'expected-version',
    });
    expect(route.access?.permission.key).toBe('payee.onboard');
    expect(route.access?.recentAuthentication).toBe(true);
    expect(route.access?.requiredFactors).toBe('multi');
  });

  test('the command takes the signed-in person, the item, the body and the deadline; the body is closed', async () => {
    const request = (body: unknown) =>
      ({
        params: { reconciliationItemId: ITEM },
        body,
        expectedVersion: 1,
        actor: { kind: 'user', id: USER },
        signal,
      }) as never;
    const body = { expected_version: 1, action: 'LOOK', reason: 'seen' };
    expect(await route.handle(request(body))).toMatchObject({ status: 200 });
    expect(asked).toEqual([
      {
        actor: { type: 'user', userId: USER },
        reconciliationItemId: ITEM,
        expectedVersion: 1,
        action: 'LOOK',
        reason: 'seen',
        providerCreatedAt: undefined,
        cancellation: signal,
      },
    ]);
    await expect(
      route.handle(request({ ...body, payee_reference: 'acct_1' })),
    ).rejects.toMatchObject({ details: { fields: ['payee_reference'] } });
    expect(asked).toHaveLength(1);
  });

  test('the published answer carries no provider reference', () => {
    const names = responseSchemas(operation('recoverPayeeAccount')).flatMap((schema) =>
      propertyNames((resolve(schema).properties as { data: Schema }).data),
    );
    expect(names.filter((n) => /reference|account|secret|key$/i.test(n))).toEqual([]);
    expect(names).toContain('payee_organization_id');
  });
});

describe('G-COM-004-9: the record at the provider that a staff item is about', () => {
  test('only the staff list of open items publishes it, and it needs the staff payment read', () => {
    const publishing = Object.values(document.paths)
      .flatMap((item) => Object.values(item))
      .filter((op) => typeof op.operationId === 'string')
      .filter((op) => JSON.stringify(op.responses).includes('application/json'))
      .filter((op) =>
        Object.values(op.responses as Record<string, { content?: Record<string, Schema> }>)
          .flatMap((response) => {
            const schema = response.content?.['application/json']?.schema as Schema | undefined;
            return schema === undefined ? [] : propertyNames(schema);
          })
          .includes('provider_record'),
      )
      .map((op) => op.operationId);
    expect(publishing).toEqual(['listReconciliationItems']);
    const route = commerceRoutes({ application: {} as never }).find(
      (r) => r.operationId === 'listReconciliationItems',
    );
    expect(route?.access?.permission.key).toBe('payment.staff-read');
  });
});

describe.each([
  ['listContractorPayoutsV2', '/payouts/v2'],
  ['listContractorPayouts', '/payouts'],
])('FIX-CON-010: %s (plan D-2 to D-6)', (operationId, path) => {
  const COMPANY = '00000000-0000-4000-8000-0000000000c1';
  const asked: unknown[][] = [];
  const known = new Set([COMPANY]);
  const application = {
    commands: {},
    queries: {
      getContractorPayouts: (...args: unknown[]) => {
        asked.push(args);
        return Promise.resolve({
          contractor_id: COMPANY,
          as_of: 'x',
          has_more: false,
          payouts: [],
          unfinished_jobs: [{ outcome: 'CHARGED' }],
        });
      },
    },
    providerCalls: {},
    payoutCalls: {},
  } as never;
  const route = commerceRoutes({
    application,
    contractorExists: (id) => Promise.resolve(known.has(id)),
  }).find((r) => r.operationId === operationId);
  if (route === undefined) throw new Error(`${operationId} is not mounted`);
  const request = (contractorId: string) =>
    ({ params: { contractorId }, actor: { kind: 'user', id: COMPANY } }) as never;

  test('a GET on the administrator key, decided in the path company, ordinary session rules', async () => {
    expect(route.method).toBe('GET');
    expect(route.path).toBe(`/api/v1/contractors/:contractorId${path}`);
    expect(route.access?.permission.key).toBe('contractor.payout-report.read');
    expect(route.access?.sessionAge).toBeUndefined();
    expect(route.access?.recentAuthentication ?? false).toBe(false);
    const organization = route.access?.organization;
    expect(await organization?.(request(COMPANY))).toBe(COMPANY);
    expect(await organization?.(request('00000000-0000-4000-8000-0000000000c2'))).toBeUndefined();
    const bare = commerceRoutes({ application }).find((r) => r.operationId === operationId);
    expect(await bare?.access?.organization?.(request(COMPANY))).toBeUndefined();
  });

  test('the query is asked for the path company only', async () => {
    await route.handle(request(COMPANY));
    expect(asked.at(-1)).toEqual([COMPANY]);
    await expect(route.handle(request('not-a-uuid'))).rejects.toMatchObject({
      code: 'COMMERCE_REQUEST_INVALID',
    });
  });

  test('OD-W6-20: an unfinished job is told by version 2 only, and its contract has no amount of the homeowner', async () => {
    const told = await route.handle(request(COMPANY));
    const v2 = operationId === 'listContractorPayoutsV2';
    expect(JSON.stringify(told).includes('CHARGED')).toBe(v2);
    const names = responseSchemas(operation('listContractorPayoutsV2')).flatMap((schema) =>
      propertyNames(schema),
    );
    expect(names).toContain('unfinished_jobs');
    expect(names).not.toContain('given_back');
    // the one amount is that of a payout to the company
    expect(names.filter((name) => name === 'amount')).toHaveLength(1);
    expect(operation('listContractorPayouts').deprecated).toBe(true);
  });

  test('owner decision 2026-12-30: version 2 answers exactly the named fields, at every level', () => {
    const [answer] = responseSchemas(operation('listContractorPayoutsV2'));
    const named = (schema: Schema | undefined): Schema => {
      if (!schema) throw new Error('the published answer has no such part');
      return resolve(schema);
    };
    const envelope = named(answer).properties as Record<string, Schema>;
    const fieldsOf = (schema: Schema | undefined): string[] => {
      const { properties, required, additionalProperties } = named(schema);
      const names = Object.keys(properties as object).sort();
      // nothing can be added unseen, and nothing named can be missing
      expect(additionalProperties).toBe(false);
      expect([...(required as string[])].sort()).toEqual(names);
      return names;
    };
    const lists = named(envelope.data).properties as Record<string, Schema>;
    const row = (list: string) => named(lists[list]).items as Schema;
    expect(fieldsOf(envelope.data)).toEqual([
      'as_of',
      'contractor_id',
      'has_more',
      'pay_waiting',
      'payouts',
      'unfinished_jobs',
    ]);
    expect(fieldsOf(row('payouts'))).toEqual([
      'amount',
      'payout_id',
      'recorded_at',
      'status',
      'status_changed_at',
      'work_order_id',
    ]);
    const amount = resolve(row('payouts')).properties as Record<string, Schema>;
    expect(fieldsOf(amount.amount)).toEqual(['amount_minor', 'currency']);
    expect(fieldsOf(row('pay_waiting'))).toEqual(['since', 'work_order_id']);
    expect(fieldsOf(row('unfinished_jobs'))).toEqual(['decided_at', 'outcome', 'work_order_id']);
  });

  test('the published answer names the amount paid out and no share, fee, payment, provider or reference (D-6)', () => {
    const names = responseSchemas(operation(operationId)).flatMap((schema) =>
      propertyNames(schema),
    );
    expect(names).toContain('amount_minor');
    expect(
      names.filter((name) => /fee|share|payment|payee|provider|reference/i.test(name)),
    ).toEqual([]);
  });
});

describe('FIX-CON-013: getOwnPayeeSetup', () => {
  const COMPANY = '00000000-0000-4000-8000-0000000000d1';
  const OTHER = '00000000-0000-4000-8000-0000000000d2';
  const asked: unknown[][] = [];
  const route = commerceRoutes({
    application: {
      commands: {},
      queries: {},
      payeeOnboarding: {
        readOwn: (...args: unknown[]) => {
          asked.push(args);
          return Promise.resolve({
            contractor_id: COMPANY,
            state: 'READY',
            provider_answered_at: '2026-12-30T10:00:00.000Z',
            next_step: null,
          });
        },
      },
    } as never,
    contractorExists: (id) => Promise.resolve(id === COMPANY),
  }).find((r) => r.operationId === 'getOwnPayeeSetup');
  if (route === undefined) throw new Error('getOwnPayeeSetup is not mounted');
  const request = (contractorId: string) =>
    ({ params: { contractorId }, actor: { kind: 'user', id: OTHER } }) as never;

  test("a GET on the administrator key, decided in the path's company and asked for it only", async () => {
    expect(route.method).toBe('GET');
    expect(route.path).toBe('/api/v1/contractors/:contractorId/payment-setup');
    expect(route.access?.permission.key).toBe('contractor.payout-report.read');
    expect(route.access?.recentAuthentication ?? false).toBe(false);
    expect(await route.access?.organization?.(request(COMPANY))).toBe(COMPANY);
    expect(await route.access?.organization?.(request(OTHER))).toBeUndefined();
    expect(await route.handle(request(COMPANY))).toMatchObject({ status: 200 });
    expect(asked).toEqual([[COMPANY]]);
    await expect(route.handle(request('not-a-uuid'))).rejects.toMatchObject({
      code: 'COMMERCE_REQUEST_INVALID',
      details: { fields: ['contractor_id'] },
    });
  });

  test('the published answer is the company, a state and a time: no account, address, person, item or reason', () => {
    const names = responseSchemas(operation('getOwnPayeeSetup')).flatMap((schema) =>
      propertyNames((resolve(schema).properties as { data: Schema }).data),
    );
    expect([...new Set(names)].sort()).toEqual([
      'contractor_id',
      'next_step',
      'provider_answered_at',
      'state',
    ]);
  });
});

describe.each([
  ['startOwnPayeeSetup', ''],
  ['renewOwnPayeeSetupAddress', '/address'],
])('FIX-CON-013 Part 2: %s', (operationId, path) => {
  const COMPANY = '00000000-0000-4000-8000-0000000000e1';
  const USER = '00000000-0000-4000-8000-0000000000e2';
  const asked: unknown[] = [];
  const command = (input: unknown) => {
    asked.push(input);
    return Promise.resolve({ contractor_id: COMPANY });
  };
  const signal = new AbortController().signal;
  const route = commerceRoutes({
    application: {
      commands: {},
      queries: {},
      payeeOnboarding:
        operationId === 'startOwnPayeeSetup' ? { startOwn: command } : { renewOwnAddress: command },
    } as never,
    contractorExists: (id) => Promise.resolve(id === COMPANY),
  }).find((r) => r.operationId === operationId);
  if (route === undefined) throw new Error(`${operationId} is not mounted`);
  const request = (body: unknown, contractorId = COMPANY) =>
    ({ params: { contractorId }, body, actor: { kind: 'user', id: USER }, signal }) as never;

  test('no request transaction and no idempotency record, on a key of its own, in the company of the path, with a recent sign-in', async () => {
    expect(route).toMatchObject({
      method: 'POST',
      path: `/api/v1/contractors/:contractorId/payment-setup${path}`,
      idempotency: 'none',
      serializationRetries: 0,
      body: 'json',
    });
    expect(route.afterReplay).toBeUndefined();
    expect(route.access?.permission.key).toBe('payee.onboard-own');
    expect(route.access?.recentAuthentication).toBe(true);
    expect(await route.access?.organization?.(request({}))).toBe(COMPANY);
    expect(await route.access?.organization?.(request({}, USER))).toBeUndefined();
  });

  test('the command takes the administrator, the company of the path and the deadline; the body is closed', async () => {
    expect(await route.handle(request({}))).toMatchObject({ status: 201 });
    const input = {
      actor: { type: 'user', userId: USER },
      contractorId: COMPANY,
      cancellation: signal,
    };
    expect(asked).toEqual([input]);
    await expect(route.handle(request({ reason: 'r' }))).rejects.toMatchObject({
      code: 'COMMERCE_REQUEST_INVALID',
      details: { fields: ['reason'] },
    });
    expect(asked).toHaveLength(1);
  });

  test('the published answer is the company and the address, and takes no key that would keep it', () => {
    const op = operation(operationId);
    expect(op.parameters as { name: string }[]).not.toContainEqual(
      expect.objectContaining({ name: 'Idempotency-Key' }),
    );
    const names = responseSchemas(op).flatMap((schema) =>
      propertyNames((resolve(schema).properties as { data: Schema }).data),
    );
    expect([...new Set(names)].sort()).toEqual([
      'contractor_id',
      'onboarding',
      'url',
      'valid_until',
    ]);
  });
});

describe('G-COM-005-10: a refused second person is recorded', () => {
  test('exactly the staff routes that change something have the step, and each says what it is about', async () => {
    const recorded: { readonly request: string; readonly on: { readonly type: string } }[] = [];
    const { application } = stubCommerceRoutes();
    const routes = commerceRoutes({
      application: {
        ...application,
        staffRefusals: {
          record: (input) => {
            recorded.push(input);
            return Promise.resolve();
          },
        },
      },
    });
    const staffWrites = routes.filter((r) => r.method === 'POST' && r.path.includes('/manage/'));
    expect(routes.filter((r) => r.afterRefusal !== undefined)).toEqual(staffWrites);
    const id = '00000000-0000-4000-8000-000000000001';
    for (const route of staffWrites) {
      const params = Object.fromEntries(
        [...route.path.matchAll(/:(\w+)/g)].map(([, name]) => [String(name), id]),
      );
      await route.afterRefusal?.(
        { params, actor: { kind: 'user', id } } as unknown as ApiRequest,
        new Error('refused'),
      );
    }
    expect(recorded.map(({ request }) => request)).toEqual(staffWrites.map((r) => r.operationId));
    const about = new Map(recorded.map(({ request, on }) => [request, on.type]));
    expect([
      about.get('refundPayment'),
      about.get('releasePayout'),
      about.get('startPayeeOnboarding'),
      about.get('resolveUnmatchedReconciliationItem'),
    ]).toEqual(['payment', 'payout', 'payee', 'reconciliation-item']);
    expect(recorded.find(({ request }) => request === 'confirmRefundOutside')).toEqual({
      actor: { type: 'user', userId: id },
      request: 'confirmRefundOutside',
      on: { type: 'payment', id },
      names: { refund_id: id, record_id: id },
      failure: new Error('refused'),
    });
  });
});
