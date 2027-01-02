import { randomUUID } from 'node:crypto';

import { PROVIDER_UNAVAILABLE } from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import { readPaymentCall, registerPaymentProviders } from '@fixora/platform-payments';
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
  seedReleaseOf,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import { type World, composeFor, newWorld, person } from './application.test-support.js';

/**
 * FIX-CON-013 Part 2 on a real PostgreSQL with the scripted provider: the company's administrator starts the setup
 * and gets another address. What the two share with the staff commands is proved in their own files; here is what
 * differs, and that both ways together make one account.
 */
const AT = new Date('2026-12-30T09:59:58.000Z');
const VALID_UNTIL = new Date('2026-12-30T10:30:00.000Z');
const FIRST = 'https://provider.example/setup/FIRST-SECRET';
const NEXT = 'https://provider.example/setup/NEXT-SECRET';

const account = (reference: string, url: string | null = FIRST) =>
  succeed({
    payeeReference: reference,
    onboarding: url === null ? null : { url, expiresAt: VALID_UNTIL },
    occurredAt: AT,
  });
const address = () => succeed({ url: NEXT, expiresAt: VALID_UNTIL });

describe('FIX-CON-013 Part 2: the company sets itself up', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const inContext = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, work);
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    inContext(() => handle.inTx(work));
  let world: World;
  let fake: ScriptedPaymentProvider;
  let app: CommerceApplication;
  let contractors: Set<string>;
  let admin: string;

  const compose = (options: { readonly noProvider?: boolean } = {}) =>
    composeFor(
      handle.db(),
      world,
      options.noProvider === true
        ? undefined
        : registerPaymentProviders({ gateway: fake.gateway, payouts: fake.payouts }),
      { payeeCompanies: { contractorExists: (id) => Promise.resolve(contractors.has(id)) } },
    );

  beforeEach(() => {
    world = newWorld();
    fake = createScriptedPaymentProvider();
    contractors = new Set();
    admin = randomUUID();
    app = compose();
  });

  const rows = async <R>(sql: string, params: readonly unknown[] = []): Promise<R[]> =>
    inTx(async (tx) => (await tx.query(sql, params as never)).rows as R[]);
  /** A company, and the person who asks belongs to it: that is what staff may not. */
  const company = (): string => {
    const id = randomUUID();
    contractors.add(id);
    world.memberships.set(admin, [id]);
    return id;
  };
  const input = (contractorId: unknown, as: string) => ({ actor: person(as), contractorId });
  const start = (id: unknown, as = admin, on = app) =>
    inContext(() => on.payeeOnboarding.startOwn(input(id, as)));
  const renew = (id: unknown, as = admin, on = app) =>
    inContext(() => on.payeeOnboarding.renewOwnAddress(input(id, as)));
  const staffStart = (id: string) =>
    inContext(() =>
      app.payeeOnboarding.start({
        actor: person(randomUUID()),
        payeeOrganizationId: id,
        reason: 'the company asked for help',
      }),
    );
  const read = (id: string, on = app) => inContext(() => on.payeeOnboarding.readOwn(id));
  const kept = (id: string) =>
    rows<{ asks: number; accounts: number; people: string[] }>(
      `SELECT (SELECT count(*)::int FROM commerce.payee_onboarding_intents WHERE payee_organization_id = $1) AS asks,
              (SELECT count(*)::int FROM commerce.payee_provider_references WHERE payee_organization_id = $1) AS accounts,
              ARRAY(SELECT user_id::text FROM commerce.payee_setup_people WHERE payee_organization_id = $1) AS people`,
      [id],
    ).then((found) => found[0]);
  /** What the platform kept of the provider's answers for this company. */
  const calls = async (id: string) => {
    const asked = await rows<{ operation_id: string }>(
      'SELECT operation_id FROM commerce.payee_onboarding_intents WHERE payee_organization_id = $1',
      [id],
    );
    const found = await inTx((tx) =>
      Promise.all(asked.map(({ operation_id: operationId }) => readPaymentCall(tx, operationId))),
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toBeDefined();
    return found;
  };
  const audit = async (id: string, by = admin) =>
    (await readAuditEvents(handle.db(), { actorId: by })).filter((e) => e.resource_id === id);
  const statusIs = (status: 'PENDING' | 'ACTIVE' | 'AUTOMATIC_PAYOUTS') => {
    fake.scripts.getPayeeStatus.script(succeed({ status, occurredAt: AT }));
  };

  test('the administrator starts it: one account, the address answered once and kept nowhere, the audit says that the company asked', async () => {
    const id = company();
    fake.scripts.onboardPayee.script(account('acct_own_start'));
    expect(await start(id)).toEqual({
      contractor_id: id,
      onboarding: { url: FIRST, valid_until: VALID_UNTIL.toISOString() },
    });
    expect(await kept(id)).toEqual({ asks: 1, accounts: 1, people: [admin] });
    const events = await audit(id);
    expect(events.map((event) => event.action).sort()).toEqual([
      'payee.onboarding.ask',
      'payee.onboarding.record',
    ]);
    for (const event of events) expect(JSON.stringify(event)).toContain('"by":"company"');
    const all = JSON.stringify([
      events,
      await rows('SELECT * FROM commerce.payee_onboarding_intents', []),
      await rows('SELECT * FROM commerce.payee_provider_references', []),
      await calls(id),
    ]);
    expect(all).not.toContain('SECRET');
    expect(JSON.stringify(events)).not.toContain('acct_own_start');
  });

  test('a second start after the account exists is refused, and "go on" answers another address', async () => {
    const id = company();
    fake.scripts.onboardPayee.script(account('acct_own_twice', null));
    // the account was made and no address came with it
    expect(await start(id)).toEqual({ contractor_id: id, onboarding: null });
    expect((await appRejection(start(id))).code).toBe('COMMERCE_PAYEE_ALREADY_ONBOARDED');
    expect((await read(id)).next_step).toBe('ADDRESS');
    statusIs('PENDING');
    fake.scripts.createOnboardingAddress.script(address());
    expect(await renew(id)).toEqual({
      contractor_id: id,
      onboarding: { url: NEXT, valid_until: VALID_UNTIL.toISOString() },
    });
    const events = await audit(id);
    expect(events.map((event) => event.action)).toContain('payee.onboarding.address-answer');
    expect(JSON.stringify(events)).not.toContain('SECRET');
    expect(await kept(id)).toMatchObject({ asks: 1, accounts: 1 });
  });

  test('a provider that did not take it: the company goes on with the same request itself', async () => {
    const id = company();
    fake.scripts.onboardPayee.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'onboardPayee'));
    expect(await appRejection(start(id))).toMatchObject({
      code: 'COMMERCE_PAYEE_ONBOARDING_UNAVAILABLE',
      retryable: true,
    });
    expect(await read(id)).toMatchObject({ state: 'BEING_PREPARED', next_step: 'START' });
    fake.scripts.onboardPayee.script(account('acct_own_again'));
    await start(id);
    expect(new Set(fake.sentOperationIds('onboardPayee')).size).toBe(1);
    expect(await kept(id)).toMatchObject({ asks: 1, accounts: 1 });
  });

  test('staff started and the request is still open: the company goes on with that request, one account', async () => {
    const id = company();
    fake.scripts.onboardPayee.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'onboardPayee'));
    await appRejection(staffStart(id));
    fake.scripts.onboardPayee.script(account('acct_staff_first'));
    expect((await start(id)).onboarding).not.toBeNull();
    expect(new Set(fake.sentOperationIds('onboardPayee')).size).toBe(1);
    expect(await kept(id)).toMatchObject({ asks: 1, accounts: 1 });
  });

  test('staff made the account: the company gets its own address for it', async () => {
    const id = company();
    fake.scripts.onboardPayee.script(account('acct_staff_made'));
    await staffStart(id);
    expect((await appRejection(start(id))).code).toBe('COMMERCE_PAYEE_ALREADY_ONBOARDED');
    statusIs('PENDING');
    fake.scripts.createOnboardingAddress.script(address());
    expect((await renew(id)).onboarding.url).toBe(NEXT);
  });

  test.each(['the company first', 'staff first'])(
    'the company and staff press at once, %s: one account',
    async (first) => {
      const id = company();
      fake.scripts.onboardPayee.script(
        account(`acct_${randomUUID()}`),
        account(`acct_${randomUUID()}`),
      );
      const presses = [() => start(id), () => staffStart(id)];
      if (first === 'staff first') presses.reverse();
      const settled = await Promise.allSettled(presses.map((press) => press()));
      expect(settled.some((result) => result.status === 'fulfilled')).toBe(true);
      for (const result of settled) {
        if (result.status === 'rejected') {
          expect(result.reason).toMatchObject({
            code: expect.stringMatching(
              /^COMMERCE_PAYEE_(ONBOARDING_UNAVAILABLE|ALREADY_ONBOARDED)$/,
            ) as string,
          });
        }
      }
      expect(fake.scripts.onboardPayee.callCount).toBe(1);
      expect(await kept(id)).toMatchObject({ asks: 1, accounts: 1 });
    },
  );

  test('two administrators of the company press at once, and one of them again: one account', async () => {
    const id = company();
    const next = randomUUID();
    fake.scripts.onboardPayee.script(...[1, 2, 3].map(() => account(`acct_${randomUUID()}`)));
    const settled = await Promise.allSettled([start(id), start(id, next), start(id)]);
    expect(settled.some((result) => result.status === 'fulfilled')).toBe(true);
    expect(fake.scripts.onboardPayee.callCount).toBe(1);
    expect(await kept(id)).toMatchObject({ asks: 1, accounts: 1 });
    // whoever comes after them makes no second one either
    expect((await appRejection(start(id, next))).code).toBe('COMMERCE_PAYEE_ALREADY_ONBOARDED');
    expect(fake.scripts.onboardPayee.callCount).toBe(1);
  });

  test('Part 3: every request for the setup is announced, whoever asks and whether or not an address comes; a refused one is not', async () => {
    const id = company();
    const announced = () =>
      world.recorded
        .flatMap(({ actor, facts }) => facts.map((fact) => ({ by: actor.id, fact })))
        .filter(({ fact }) => fact.kind === 'PAYEE_SETUP_REQUESTED');
    const by = (who: string) => ({
      by: who,
      fact: { kind: 'PAYEE_SETUP_REQUESTED', payeeOrganizationId: id, requestedAt: world.now },
    });
    // the provider does not take it: somebody asked all the same
    fake.scripts.onboardPayee.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'onboardPayee'));
    await appRejection(start(id));
    expect(announced()).toEqual([by(admin)]);
    // staff go on with the same request
    fake.scripts.onboardPayee.script(account('acct_announced'));
    await staffStart(id);
    expect(announced()).toHaveLength(2);
    expect(announced()[1]?.by).not.toBe(admin);
    // the account exists: a start is refused and announces nothing
    await appRejection(start(id));
    expect(announced()).toHaveLength(2);
    statusIs('PENDING');
    fake.scripts.createOnboardingAddress.script(address());
    await renew(id);
    expect(announced()[2]).toEqual(by(admin));
    // so does one whose setup is finished
    statusIs('ACTIVE');
    await appRejection(renew(id));
    expect(announced()).toHaveLength(3);
  });

  test('another administrator goes on after the first one: the setup belongs to the company', async () => {
    const id = company();
    fake.scripts.onboardPayee.script(account('acct_two_admins'));
    await start(id);
    const next = randomUUID();
    statusIs('PENDING');
    fake.scripts.createOnboardingAddress.script(address());
    expect((await renew(id, next)).onboarding.url).toBe(NEXT);
    expect((await kept(id))?.people.sort()).toEqual([admin, next].sort());
  });

  test('who asks is kept before the provider is, so that they never release a payout; who released one is refused (OD-COM-002-06)', async () => {
    const id = company();
    // no address came of it, and the person is kept all the same (that a release then refuses them: `payouts`)
    fake.scripts.onboardPayee.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'onboardPayee'));
    await appRejection(start(id));
    expect((await kept(id))?.people).toEqual([admin]);
    const other = company();
    const releaser = randomUUID();
    await inTx((tx) => seedReleaseOf(tx, other, releaser, randomUUID(), fake.providers.provider));
    expect(await appRejection(start(other, releaser))).toMatchObject({
      code: 'COMMERCE_PRECONDITION_NOT_MET',
      details: { precondition: 'PAYOUT_SENT_BY_YOU' },
    });
    expect(await kept(other)).toEqual({ asks: 0, accounts: 0, people: [] });
  });

  test('an unclear answer: a person has it, nothing is sent again, and the company is told only that it is being prepared', async () => {
    const id = company();
    fake.scripts.onboardPayee.script(fail(new Error('the answer was lost')));
    const prepared = { code: 'COMMERCE_PAYEE_SETUP_BEING_PREPARED', status: 409, retryable: false };
    expect(await appRejection(start(id))).toMatchObject(prepared);
    expect(await appRejection(start(id))).toMatchObject(prepared);
    expect(await appRejection(renew(id))).toMatchObject(prepared);
    expect(fake.scripts.onboardPayee.callCount).toBe(1);
    expect(await read(id)).toMatchObject({ state: 'BEING_PREPARED', next_step: null });
  });

  test('a finished setup gets no address; payouts that are not held read as being prepared', async () => {
    const id = company();
    fake.scripts.onboardPayee.script(account('acct_done'));
    await start(id);
    statusIs('ACTIVE');
    expect((await appRejection(renew(id))).code).toBe('COMMERCE_PAYEE_SETUP_FINISHED');
    expect(await read(id)).toMatchObject({ state: 'READY', next_step: null });
    statusIs('AUTOMATIC_PAYOUTS');
    expect((await appRejection(renew(id))).code).toBe('COMMERCE_PAYEE_SETUP_BEING_PREPARED');
    expect(fake.scripts.createOnboardingAddress.callCount).toBe(0);
  });

  test('where setup is withheld: refused before anything is written or sent, for a start and for an address', async () => {
    const [without, withAccount] = [company(), company()];
    fake.scripts.onboardPayee.script(account('acct_withheld'));
    await start(withAccount);
    const before = [await kept(without), await kept(withAccount), await audit(withAccount)];
    fake = createScriptedPaymentProvider({ onboardsPayees: false });
    const withheld = compose();
    const other = randomUUID();
    for (const press of [
      () => start(without, other, withheld),
      () => start(withAccount, other, withheld),
      () => renew(withAccount, other, withheld),
    ]) {
      expect(await appRejection(press())).toMatchObject({
        code: 'COMMERCE_PAYEE_SETUP_ADDRESS_REFUSED',
        retryable: false,
      });
    }
    expect([await kept(without), await kept(withAccount), await audit(withAccount)]).toEqual(
      before,
    );
    expect(await audit(without, other)).toEqual([]);
    expect(await audit(withAccount, other)).toEqual([]);
    expect(fake.scripts.onboardPayee.callCount).toBe(0);
    expect(fake.scripts.getPayeeStatus.callCount).toBe(0);
    expect(fake.scripts.createOnboardingAddress.callCount).toBe(0);
    const unselected = await appRejection(start(without, admin, compose({ noProvider: true })));
    expect(unselected.code).toBe('COMMERCE_PROVIDER_NOT_CONFIGURED');
  });

  test('no company, no id, no person: refused before any write or call', async () => {
    const unknown = randomUUID();
    expect((await appRejection(start(unknown))).code).toBe('COMMERCE_PAYEE_NOT_FOUND');
    expect((await appRejection(renew(unknown))).code).toBe('COMMERCE_PAYEE_NOT_FOUND');
    expect(await appRejection(start('not-a-uuid'))).toMatchObject({
      code: 'COMMERCE_REQUEST_INVALID',
      details: { fields: ['contractor_id'] },
    });
    const id = company();
    await expect(
      inContext(() =>
        app.payeeOnboarding.startOwn({ actor: { type: 'system' }, contractorId: id }),
      ),
    ).rejects.toBeInstanceOf(TypeError);
    expect(await kept(id)).toEqual({ asks: 0, accounts: 0, people: [] });
    expect(fake.scripts.onboardPayee.callCount).toBe(0);
  });
});
