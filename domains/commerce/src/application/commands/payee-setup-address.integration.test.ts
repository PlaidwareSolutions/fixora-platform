import { randomUUID } from 'node:crypto';

import { PROVIDER_REJECTED, PROVIDER_UNAVAILABLE } from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { type Transaction, isInsideTransaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import {
  type MarketplacePayoutProvider,
  type PayeeStatus,
  registerPaymentProviders,
} from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  fail,
  scriptedFailure,
  succeed,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { CommerceApplication } from '../../contracts/application.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import { type World, composeFor, newWorld, person } from './application.test-support.js';

/**
 * G-COM-002-11 (a) (`docs/implementation/G-COM-002-9-plan.md`, section 7) on a real PostgreSQL with the
 * scripted provider: `RenewPayeeOnboardingAddress` asks for another setup address of a company that has
 * its account. The address is answered once and kept nowhere, and every refusal comes before the ask.
 */
const AT = new Date('2026-12-25T09:59:58.000Z');
const VALID_UNTIL = new Date('2026-12-25T10:30:00.000Z');
const FIRST = 'https://provider.example/setup/FIRST-SECRET';
const NEXT = 'https://provider.example/setup/NEXT-SECRET';
const STARTER = randomUUID();

describe('G-COM-002-11: RenewPayeeOnboardingAddress', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inContext = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, work);
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    inContext(() => handle.inTx(work));
  let world: World;
  let fake: ScriptedPaymentProvider;
  let app: CommerceApplication;
  let contractors: Set<string>;
  let staff: string;
  let insideAtCall: boolean[];
  /** What the audit held when the provider was asked for the address. */
  let auditedAtCall: string[];
  /** What happens elsewhere while the status is being read. */
  let duringRead: (() => Promise<unknown>) | undefined;

  const compose = (options: { readonly noProvider?: boolean } = {}) => {
    const getPayeeStatus = fake.payouts.getPayeeStatus.bind(fake.payouts);
    const createOnboardingAddress = fake.payouts.createOnboardingAddress.bind(fake.payouts);
    const payouts: MarketplacePayoutProvider = Object.freeze({
      ...fake.payouts,
      getPayeeStatus: async (...args: Parameters<typeof getPayeeStatus>) => {
        insideAtCall.push(isInsideTransaction());
        const meanwhile = duringRead;
        duringRead = undefined;
        await meanwhile?.();
        return getPayeeStatus(...args);
      },
      createOnboardingAddress: async (...args: Parameters<typeof createOnboardingAddress>) => {
        insideAtCall.push(isInsideTransaction());
        auditedAtCall = (await readAuditEvents(db(), { actorId: staff })).map((e) => e.action);
        return createOnboardingAddress(...args);
      },
    });
    return composeFor(
      db(),
      world,
      options.noProvider === true
        ? undefined
        : registerPaymentProviders({ gateway: fake.gateway, payouts }),
      { payeeCompanies: { contractorExists: (id) => Promise.resolve(contractors.has(id)) } },
    );
  };

  beforeEach(() => {
    world = newWorld();
    fake = createScriptedPaymentProvider();
    contractors = new Set();
    staff = randomUUID();
    insideAtCall = [];
    auditedAtCall = [];
    duringRead = undefined;
    app = compose();
  });

  const rows = async <R>(sql: string, params: readonly unknown[] = []): Promise<R[]> =>
    inTx(async (tx) => (await tx.query(sql, params as never)).rows as R[]);
  const company = (): string => {
    const id = randomUUID();
    contractors.add(id);
    return id;
  };
  const start = (payeeOrganizationId: string) =>
    inContext(() =>
      app.payeeOnboarding.start({
        actor: person(STARTER),
        payeeOrganizationId,
        reason: 'the company asked to be paid',
      }),
    );
  /** A company that has its account. */
  async function onboarded(): Promise<{ id: string; reference: string }> {
    const id = company();
    const reference = `acct_${randomUUID()}`;
    fake.scripts.onboardPayee.script(
      succeed({
        payeeReference: reference,
        onboarding: { url: FIRST, expiresAt: VALID_UNTIL },
        occurredAt: AT,
      }),
    );
    await start(id);
    return { id, reference };
  }
  const renew = (
    payeeOrganizationId: unknown,
    more: {
      readonly as?: string;
      readonly reason?: unknown;
      readonly on?: CommerceApplication;
    } = {},
  ) =>
    inContext(() =>
      (more.on ?? app).payeeOnboarding.renewAddress({
        actor: person(more.as ?? staff),
        payeeOrganizationId,
        reason: 'reason' in more ? more.reason : 'the address ran out',
      }),
    );
  const statusIs = (...statuses: PayeeStatus[]) => {
    fake.scripts.getPayeeStatus.script(
      ...statuses.map((status) => succeed({ status, occurredAt: AT })),
    );
  };
  const address = (url = NEXT) => succeed({ url, expiresAt: VALID_UNTIL });
  const audit = async () =>
    [...(await readAuditEvents(db(), { actorId: staff }))].sort((a, b) =>
      a.action.localeCompare(b.action),
    );
  const asked = () => fake.scripts.createOnboardingAddress.callCount;
  const nothingAsked = async () => {
    expect(asked()).toBe(0);
    expect(await audit()).toEqual([]);
  };

  test.each(['PENDING', 'RESTRICTED'] as const)(
    'an account that is %s: the new address is answered, asked for outside any transaction after its audit row',
    async (status) => {
      const { id, reference } = await onboarded();
      statusIs(status);
      fake.scripts.createOnboardingAddress.script(address());
      expect(await renew(id)).toEqual({
        payee_organization_id: id,
        onboarding: { url: NEXT, valid_until: VALID_UNTIL.toISOString() },
      });
      expect(fake.sentInputs('getPayeeStatus')).toEqual([{ payeeReference: reference }]);
      expect(fake.sentInputs('createOnboardingAddress')).toEqual([{ payeeReference: reference }]);
      expect(insideAtCall).toEqual([false, false]);
      expect(auditedAtCall).toEqual(['payee.onboarding.address']);
    },
  );

  test('an account the provider pays out by itself gets no address, and nothing is asked', async () => {
    const { id } = await onboarded();
    statusIs('AUTOMATIC_PAYOUTS');
    expect(await appRejection(renew(id))).toMatchObject({
      code: 'COMMERCE_PAYEE_PAYOUTS_NOT_HELD',
      retryable: false,
    });
    await nothingAsked();
  });

  test('the audit says who, for which company, why and whether an address came; nothing keeps the address', async () => {
    const { id, reference } = await onboarded();
    statusIs('PENDING');
    fake.scripts.createOnboardingAddress.script(address());
    await renew(id);
    const events = await audit();
    expect(events).toMatchObject([
      {
        action: 'payee.onboarding.address',
        actor_id: staff,
        resource_type: 'payee',
        resource_id: id,
        reason: 'the address ran out',
      },
      { action: 'payee.onboarding.address-answer', resource_id: id },
    ]);
    expect(JSON.stringify(events[1])).toContain('"answered":true');
    const kept = JSON.stringify([
      events,
      await rows(
        'SELECT * FROM commerce.payee_onboarding_intents WHERE payee_organization_id = $1',
        [id],
      ),
      await rows(
        'SELECT * FROM commerce.payee_provider_references WHERE payee_organization_id = $1',
        [id],
      ),
    ]);
    expect(kept).not.toContain('SECRET');
    expect(JSON.stringify(events)).not.toContain(reference);
  });

  test('whoever asks for another address is kept as a person who set the company up, also when none came (OD-COM-002-06)', async () => {
    const { id } = await onboarded();
    const other = randomUUID();
    const kept = async () =>
      (
        await rows<{ user_id: string }>(
          'SELECT user_id FROM commerce.payee_setup_people WHERE payee_organization_id = $1',
          [id],
        )
      ).map((row) => row.user_id);
    expect(await kept()).not.toContain(other);
    statusIs('PENDING');
    fake.scripts.createOnboardingAddress.script(
      scriptedFailure(PROVIDER_UNAVAILABLE, 'createOnboardingAddress'),
    );
    await appRejection(renew(id, { as: other }));
    expect(await kept()).toContain(other);
  });

  test('each press asks anew: two presses, two addresses', async () => {
    const { id } = await onboarded();
    statusIs('PENDING', 'PENDING');
    fake.scripts.createOnboardingAddress.script(address(), address(`${NEXT}-2`));
    expect((await renew(id)).onboarding.url).toBe(NEXT);
    expect((await renew(id)).onboarding.url).toBe(`${NEXT}-2`);
    expect(await audit()).toHaveLength(4);
  });

  test.each([
    ['lost', fail(new Error('the answer was lost'))],
    ['not taken', scriptedFailure(PROVIDER_UNAVAILABLE, 'createOnboardingAddress')],
    ['unreadable', succeed({ url: 'http://provider.example', expiresAt: VALID_UNTIL })],
  ])(
    'an answer that was %s: retryable, sent once, recorded, and another press works',
    async (_, outcome) => {
      const { id } = await onboarded();
      statusIs('PENDING', 'PENDING');
      fake.scripts.createOnboardingAddress.script(outcome, address());
      expect(await appRejection(renew(id))).toMatchObject({
        code: 'COMMERCE_PAYEE_SETUP_ADDRESS_UNAVAILABLE',
        status: 503,
        retryable: true,
      });
      expect(asked()).toBe(1);
      const events = await audit();
      expect(events.map((event) => event.action)).toEqual([
        'payee.onboarding.address',
        'payee.onboarding.address-answer',
      ]);
      expect(JSON.stringify(events[1])).toContain('"answered":false');
      // the company is not held by it
      expect((await renew(id)).onboarding.url).toBe(NEXT);
    },
  );

  test('an address the provider refuses for good, or that is withheld: recorded, and nobody is told to try again', async () => {
    const { id } = await onboarded();
    statusIs('PENDING');
    fake.scripts.createOnboardingAddress.script(
      scriptedFailure(PROVIDER_REJECTED, 'createOnboardingAddress'),
    );
    expect(await appRejection(renew(id))).toMatchObject({
      code: 'COMMERCE_PAYEE_SETUP_ADDRESS_REFUSED',
      status: 503,
      retryable: false,
    });
    expect(asked()).toBe(1);
    const events = await audit();
    expect(events.map((event) => event.action)).toEqual([
      'payee.onboarding.address',
      'payee.onboarding.address-answer',
    ]);
    expect(JSON.stringify(events[1])).toContain('"answered":false');
  });

  test('a status the provider refuses for good: no address is asked for, and nobody is told to try again', async () => {
    const { id } = await onboarded();
    fake.scripts.getPayeeStatus.script(scriptedFailure(PROVIDER_REJECTED, 'getPayeeStatus'));
    expect(await appRejection(renew(id))).toMatchObject({
      code: 'COMMERCE_PAYEE_SETUP_ADDRESS_REFUSED',
      retryable: false,
    });
    await nothingAsked();
  });

  test('a finished setup is refused: nothing is asked for and nothing written', async () => {
    const { id } = await onboarded();
    statusIs('ACTIVE');
    expect(await appRejection(renew(id))).toMatchObject({
      code: 'COMMERCE_PAYEE_SETUP_FINISHED',
      status: 409,
      retryable: false,
    });
    await nothingAsked();
  });

  test('a status that cannot be read is no permission', async () => {
    const { id } = await onboarded();
    fake.scripts.getPayeeStatus.script(fail(new Error('lost')));
    expect((await appRejection(renew(id))).code).toBe('COMMERCE_PAYEE_SETUP_ADDRESS_UNAVAILABLE');
    await nothingAsked();
  });

  test('a company without an account is refused before the provider is asked anything', async () => {
    const id = company();
    expect(await appRejection(renew(id))).toMatchObject({
      code: 'COMMERCE_PAYEE_NOT_ONBOARDED',
      status: 409,
    });
    expect(fake.scripts.getPayeeStatus.callCount).toBe(0);
    await nothingAsked();
  });

  test('a company whose account is with a person is refused, with or without a stored account', async () => {
    const lost = company();
    fake.scripts.onboardPayee.script(fail(new Error('the answer was lost')));
    await appRejection(start(lost));
    expect((await appRejection(renew(lost))).code).toBe('COMMERCE_PAYEE_ONBOARDING_HELD');

    const { id } = await onboarded();
    await openItem(id);
    expect((await appRejection(renew(id))).code).toBe('COMMERCE_PAYEE_ONBOARDING_HELD');
    expect(fake.scripts.getPayeeStatus.callCount).toBe(0);
    await nothingAsked();
  });

  test('an item opened while the status was read stops the ask too', async () => {
    const { id } = await onboarded();
    statusIs('PENDING');
    duringRead = () => openItem(id);
    expect((await appRejection(renew(id))).code).toBe('COMMERCE_PAYEE_ONBOARDING_HELD');
    await nothingAsked();
  });

  /** The provider answered two accounts for the company: a person has the item. */
  const openItem = async (id: string): Promise<void> => {
    const [ask] = await rows<{ operation_id: string }>(
      'SELECT operation_id FROM commerce.payee_onboarding_intents WHERE payee_organization_id = $1',
      [id],
    );
    const item = randomUUID();
    await inTx(async (tx) => {
      await tx.query(
        "INSERT INTO commerce.reconciliation_items (id, kind, difference_minor, currency, detected_at) VALUES ($1, 'PROVIDER_ANSWER_CONFLICT', 0, 'USD', now())",
        [item],
      );
      await tx.query(
        'INSERT INTO commerce.reconciliation_item_operations (reconciliation_item_id, operation_id) VALUES ($1, $2)',
        [item, String(ask?.operation_id)],
      );
    });
  };

  test('a member of the company is refused before the provider is asked anything', async () => {
    const { id } = await onboarded();
    world.memberships.set(staff, [id]);
    expect((await appRejection(renew(id))).code).toBe('COMMERCE_ACTOR_NOT_PERMITTED');
    expect(fake.scripts.getPayeeStatus.callCount).toBe(0);
    await nothingAsked();
  });

  test('the other refusals come before any write or request', async () => {
    const { id } = await onboarded();
    expect((await appRejection(renew(randomUUID()))).code).toBe('COMMERCE_PAYEE_NOT_FOUND');
    for (const reason of [undefined, '   ', 'x'.repeat(501), 7]) {
      expect(await appRejection(renew(id, { reason }))).toMatchObject({
        code: 'COMMERCE_REQUEST_INVALID',
        details: { fields: ['reason'] },
      });
    }
    expect(await appRejection(renew('no-uuid'))).toMatchObject({
      details: { fields: ['organization_id'] },
    });
    expect((await appRejection(renew(id, { on: compose({ noProvider: true }) }))).code).toBe(
      'COMMERCE_PROVIDER_NOT_CONFIGURED',
    );
    await expect(
      app.payeeOnboarding.renewAddress({
        actor: { type: 'system' },
        payeeOrganizationId: id,
        reason: 'r',
      }),
    ).rejects.toBeInstanceOf(TypeError);
    expect(fake.scripts.getPayeeStatus.callCount).toBe(0);
    await nothingAsked();
  });
});
