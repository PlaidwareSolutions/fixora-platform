import { randomUUID } from 'node:crypto';

import {
  NEVER_CANCELLED,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { type Transaction, isInsideTransaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import {
  type MarketplacePayoutProvider,
  callPaymentProvider,
  registerPaymentProviders,
} from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  fail,
  lapseTestPaymentCall,
  saveUncomparedReference,
  scriptedFailure,
  succeed,
  setTestPaymentCall,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { CommerceApplication } from '../../contracts/application.js';
import {
  appRejection,
  seedReleaseOf,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import { payeeOnboardingIntentRepository } from '../../infrastructure/repositories/payee-onboarding-repository.js';
import { payeeReferenceRepository } from '../../infrastructure/repositories/payout-release-repository.js';
import { type World, composeFor, newWorld, person } from './application.test-support.js';
import { whileWaiting } from './waiting-request.test-support.js';

/**
 * FIX-COM-002 Part 11 (plan P11-D1 to P11-D8; G-COM-002-7; owner decision 2026-12-02) on a real
 * PostgreSQL with the scripted provider: `StartPayeeOnboarding` creates a contractor company's
 * provider account once, under an ask recorded before the call (ADR-0019 PC-4), records its
 * reference as the payee reference and answers the hosted onboarding address without keeping it;
 * the provider call is outside any transaction; every refusal comes before any write or call.
 */
const AT = new Date('2026-12-02T09:59:58.000Z');
const VALID_UNTIL = new Date('2026-12-02T10:30:00.000Z');
const ADDRESS = 'https://provider.example/onboard/one';

const account = (reference: string, url: string | null = ADDRESS) =>
  succeed({
    payeeReference: reference,
    onboarding: url === null ? null : { url, expiresAt: VALID_UNTIL },
    occurredAt: AT,
  });

describe('FIX-COM-002 Part 11: StartPayeeOnboarding', () => {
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
  let supplyDown: boolean;
  let supplyAsked: number;
  let insideAtCall: boolean[];
  /** What happens elsewhere while the next provider call is on its way. */
  let duringCall: (() => Promise<void>) | undefined;
  let staff: string;

  const compose = (
    options: { readonly noSupply?: boolean; readonly noProvider?: boolean } = {},
  ) => {
    const onboard = fake.payouts.onboardPayee.bind(fake.payouts) as (...a: unknown[]) => unknown;
    const payouts = Object.freeze({
      ...fake.payouts,
      provider: fake.payouts.provider,
      onboardPayee: async (...args: unknown[]) => {
        insideAtCall.push(isInsideTransaction());
        const meanwhile = duringCall;
        duringCall = undefined;
        await meanwhile?.();
        return onboard(...args);
      },
    }) as unknown as MarketplacePayoutProvider;
    return composeFor(
      db(),
      world,
      options.noProvider === true
        ? undefined
        : registerPaymentProviders({ gateway: fake.gateway, payouts }),
      options.noSupply === true
        ? {}
        : {
            payeeCompanies: {
              contractorExists: (id: string) => {
                supplyAsked += 1;
                if (supplyDown) return Promise.reject(new Error('supply down'));
                return Promise.resolve(contractors.has(id));
              },
            },
          },
    );
  };

  beforeEach(() => {
    world = newWorld();
    fake = createScriptedPaymentProvider();
    contractors = new Set();
    supplyDown = false;
    supplyAsked = 0;
    insideAtCall = [];
    duringCall = undefined;
    staff = randomUUID();
    app = compose();
  });

  const rows = async <R>(sql: string, params: readonly unknown[] = []): Promise<R[]> =>
    inTx(async (tx: Transaction) => (await tx.query(sql, params as never)).rows as R[]);
  const company = (): string => {
    const id = randomUUID();
    contractors.add(id);
    return id;
  };
  const start = (
    payeeOrganizationId: unknown,
    options: {
      readonly as?: string;
      readonly reason?: unknown;
      readonly on?: CommerceApplication;
    } = {},
  ) =>
    inContext(() =>
      (options.on ?? app).payeeOnboarding.start({
        actor: person(options.as ?? staff),
        payeeOrganizationId,
        reason: 'reason' in options ? options.reason : 'the company asked to be paid',
      }),
    );
  const references = (id: string) =>
    rows<{ provider_payee_reference: string; provider: string }>(
      'SELECT provider_payee_reference, provider FROM commerce.payee_provider_references WHERE payee_organization_id = $1',
      [id],
    );
  const asks = (id: string) =>
    rows<{ operation_id: string; resolution: string | null; asked_by_user_id: string }>(
      'SELECT operation_id, resolution, asked_by_user_id FROM commerce.payee_onboarding_intents WHERE payee_organization_id = $1 ORDER BY asked_at, created_at, operation_id',
      [id],
    );
  const audit = async (id: string) =>
    (await readAuditEvents(db(), { actorId: staff })).filter((event) => event.resource_id === id);

  test("the first request creates the company's account once, records its reference and answers the hosted address only", async () => {
    const id = company();
    fake.scripts.onboardPayee.script(account('acct_one'));
    const answered = await start(id);
    expect(answered).toEqual({
      payee_organization_id: id,
      provider: fake.providers.provider,
      onboarding: { url: ADDRESS, valid_until: VALID_UNTIL.toISOString() },
    });
    expect(insideAtCall).toEqual([false]);
    expect(await references(id)).toEqual([
      { provider_payee_reference: 'acct_one', provider: fake.providers.provider },
    ]);
    const recorded = await asks(id);
    expect(recorded).toEqual([
      {
        operation_id: expect.any(String) as string,
        resolution: 'RECORDED',
        asked_by_user_id: staff,
      },
    ]);
    expect(fake.sentOperationIds('onboardPayee')).toEqual([recorded[0]?.operation_id]);
    const events = await audit(id);
    expect(events.map((event) => event.action).sort()).toEqual([
      'payee.onboarding.ask',
      'payee.onboarding.record',
    ]);
    const ask = events.find((event) => event.action === 'payee.onboarding.ask');
    expect(ask).toMatchObject({
      actor_id: staff,
      resource_type: 'payee',
      reason: 'the company asked to be paid',
    });
    // the audit, like the ask, keeps no reference and no address
    const kept = JSON.stringify([events, recorded]);
    expect(kept).not.toContain('acct_one');
    expect(kept).not.toContain(ADDRESS);
  });

  test('whoever released a payout of the company does not start its setup nor go on with it; another person does (OD-COM-002-06)', async () => {
    const id = company();
    const [releaser, repeater] = [randomUUID(), randomUUID()];
    await inTx((tx) => seedReleaseOf(tx, id, releaser, repeater, fake.providers.provider));
    const refused = async () => {
      for (const as of [releaser, repeater]) {
        expect(await appRejection(start(id, { as }))).toMatchObject({
          code: 'COMMERCE_PRECONDITION_NOT_MET',
          details: { precondition: 'PAYOUT_SENT_BY_YOU' },
        });
      }
    };
    await refused();
    expect(fake.scripts.onboardPayee.callCount).toBe(0);
    fake.scripts.onboardPayee.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'onboardPayee'));
    await appRejection(start(id));
    // the ask of another person is open now
    await refused();
    expect(fake.scripts.onboardPayee.callCount).toBe(1);
    fake.scripts.onboardPayee.script(account('acct_after_a_payout'));
    expect((await start(id)).onboarding).not.toBeNull();
    // a payout of another company does not count
    const elsewhere = company();
    fake.scripts.onboardPayee.script(account('acct_elsewhere'));
    expect((await start(elsewhere, { as: releaser })).onboarding).not.toBeNull();
  });

  test('whoever asks is kept as a person who set it up, also one who goes on with an open ask (OD-COM-002-06)', async () => {
    const id = company();
    const people = async () =>
      (
        await rows<{ user_id: string }>(
          'SELECT user_id FROM commerce.payee_setup_people WHERE payee_organization_id = $1',
          [id],
        )
      ).map((row) => row.user_id);
    let atCall: string[] = [];
    duringCall = async () => {
      atCall = await people();
    };
    fake.scripts.onboardPayee.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'onboardPayee'));
    await appRejection(start(id));
    // kept before the provider was asked: it may answer with the setup address
    expect(atCall).toEqual([staff]);
    const other = randomUUID();
    fake.scripts.onboardPayee.script(account('acct_two_people'));
    await start(id, { as: other });
    expect((await people()).sort()).toEqual([staff, other].sort());
    // refused: this person never got near the account
    const late = randomUUID();
    await appRejection(start(id, { as: late }));
    expect(await people()).not.toContain(late);
  });

  test('a company with its account is refused before any write or call', async () => {
    const id = company();
    fake.scripts.onboardPayee.script(account('acct_two'));
    await start(id);
    const refused = await appRejection(start(id));
    expect(refused).toMatchObject({ code: 'COMMERCE_PAYEE_ALREADY_ONBOARDED', status: 409 });
    expect(fake.scripts.onboardPayee.callCount).toBe(1);
    expect(await asks(id)).toHaveLength(1);
    expect(await audit(id)).toHaveLength(2);
  });

  test('two first requests at once create one account', async () => {
    const id = company();
    fake.scripts.onboardPayee.script(account('acct_three'), account('acct_three_b'));
    const settled = await Promise.allSettled([start(id), start(id, { as: randomUUID() })]);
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
    expect(await references(id)).toHaveLength(1);
    expect((await asks(id)).map((ask) => ask.resolution)).toEqual(['RECORDED']);
  });

  test.each([
    ['is still being answered', false],
    ['has its account', true],
  ] as const)(
    'a first request that waited while another one asked, and that one %s: never a second account',
    async (_name, answered) => {
      const id = company();
      const { provider } = fake.providers;
      const operationId = randomUUID();
      const [first, second] = [`acct_first_${id.slice(0, 12)}`, `acct_late_${id.slice(0, 12)}`];
      fake.scripts.onboardPayee.script(account(second));
      // every request holds the lock of the company while it asks; the late one waits for the other's
      const { late } = await whileWaiting(inTx, {
        lock: (tx) =>
          payeeReferenceRepository.lockPayeePeople(tx, { payeeOrganizationId: id, provider }),
        waitsIn: "query LIKE '%lock_payee_people%'",
        late: (): Promise<unknown> => (answered ? appRejection(start(id)) : start(id)),
        write: async (tx) => {
          await payeeOnboardingIntentRepository.recordOnboardingIntent(tx, {
            operationId,
            payeeOrganizationId: id,
            provider,
            askedByUserId: randomUUID(),
            askedAt: world.now,
          });
          if (!answered) return;
          await payeeReferenceRepository.recordPayeeReference(tx, {
            payeeOrganizationId: id,
            provider,
            providerPayeeReference: first,
            recordedAt: world.now,
          });
          await payeeOnboardingIntentRepository.resolveOnboardingIntent(
            tx,
            operationId,
            'RECORDED',
            world.now,
          );
        },
      });
      if (answered) {
        expect(await late).toMatchObject({ code: 'COMMERCE_PAYEE_ALREADY_ONBOARDED' });
        expect(fake.scripts.onboardPayee.callCount).toBe(0);
      } else {
        await late;
        // it goes on with the ask that is open, under the same id, so the provider knows it as one request
        expect(fake.sentOperationIds('onboardPayee')).toEqual([operationId]);
      }
      expect((await references(id)).map((row) => row.provider_payee_reference)).toEqual([
        answered ? first : second,
      ]);
      expect((await asks(id)).map((ask) => ask.resolution)).toEqual(['RECORDED']);
    },
  );

  test('provider unavailable: refused retryably, the ask stays open, and the next request sends the same operation id', async () => {
    const id = company();
    fake.scripts.onboardPayee.script(
      scriptedFailure(PROVIDER_UNAVAILABLE, 'onboardPayee'),
      account('acct_four'),
    );
    const refused = await appRejection(start(id));
    expect(refused).toMatchObject({
      code: 'COMMERCE_PAYEE_ONBOARDING_UNAVAILABLE',
      retryable: true,
    });
    expect((await asks(id)).map((ask) => ask.resolution)).toEqual([null]);
    expect(await references(id)).toEqual([]);
    const answered = await start(id, { as: randomUUID() });
    expect(answered.onboarding).not.toBeNull();
    const sent = fake.sentOperationIds('onboardPayee');
    expect(sent).toHaveLength(2);
    expect(sent[1]).toBe(sent[0]);
    // the ask keeps who asked first; one ask, one audit row for it
    expect(await asks(id)).toEqual([
      { operation_id: sent[0], resolution: 'RECORDED', asked_by_user_id: staff },
    ]);
  });

  test('unknown outcome: the company is held, nothing is sent again, the ask stays open (PC-5)', async () => {
    const id = company();
    fake.scripts.onboardPayee.script(fail(new Error('the answer was lost')));
    const first = await appRejection(start(id));
    const second = await appRejection(start(id));
    for (const refused of [first, second]) {
      expect(refused).toMatchObject({ code: 'COMMERCE_PAYEE_ONBOARDING_HELD', retryable: false });
    }
    expect(fake.scripts.onboardPayee.callCount).toBe(1);
    expect((await asks(id)).map((ask) => ask.resolution)).toEqual([null]);
    expect(await references(id)).toEqual([]);
  });

  describe('Part 15 (G-COM-002-11 b): an unclear onboarding reaches a person', () => {
    const items = (id: string) =>
      rows<{ id: string; kind: string; status: string; payment_id: string | null }>(
        `SELECT i.id, i.kind, i.status, i.payment_id
           FROM commerce.reconciliation_items i
           JOIN commerce.reconciliation_item_operations o ON o.reconciliation_item_id = i.id
           JOIN commerce.payee_onboarding_intents a ON a.operation_id = o.operation_id
          WHERE a.payee_organization_id = $1 ORDER BY i.detected_at, i.id`,
        [id],
      );
    test('one item, with no payment, however often staff ask; nothing is sent again', async () => {
      const id = company();
      fake.scripts.onboardPayee.script(fail(new Error('the answer was lost')));
      expect((await appRejection(start(id))).code).toBe('COMMERCE_PAYEE_ONBOARDING_HELD');
      // from the first request on, not only once somebody asks again
      expect(await items(id)).toHaveLength(1);
      for (let ask = 0; ask < 2; ask += 1) {
        expect((await appRejection(start(id))).code).toBe('COMMERCE_PAYEE_ONBOARDING_HELD');
      }
      expect(await items(id)).toEqual([
        {
          id: expect.any(String) as string,
          kind: 'PROVIDER_OUTCOME_UNKNOWN',
          status: 'OPEN',
          payment_id: null,
        },
      ]);
      expect(fake.scripts.onboardPayee.callCount).toBe(1);
      expect((await asks(id)).map((ask) => ask.resolution)).toEqual([null]);
      expect(await references(id)).toEqual([]);
      // announced once, in the item's own transaction (G-COM-002-11 b)
      // after the request itself (FIX-CON-013 Part 3); the refused repeats announce nothing
      expect(world.recorded.flatMap(({ facts }) => facts.map((fact) => fact.kind))).toEqual([
        'PAYEE_SETUP_REQUESTED',
        'RECONCILIATION_ITEM_OPENED',
      ]);
    });

    test('an answer that disagrees with its call record (PC-9): one item, and no later request records either', async () => {
      const id = company();
      duringCall = async () => {
        await inTx(async (tx) =>
          setTestPaymentCall(tx, String((await asks(id))[0]?.operation_id), {
            ANSWERED_BY_A_READ: 'acct_other',
          }),
        );
      };
      fake.scripts.onboardPayee.script(account('acct_own'));
      for (let ask = 0; ask < 2; ask += 1) {
        expect((await appRejection(start(id))).code).toBe('COMMERCE_PAYEE_ONBOARDING_HELD');
      }
      expect((await items(id)).map((item) => item.kind)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
      expect(await references(id)).toEqual([]);
      expect(fake.scripts.onboardPayee.callCount).toBe(1);
    });

    test('another answer was already stored: the first stays, and a person hears of the second account', async () => {
      const id = company();
      const other = `acct_${randomUUID()}`;
      duringCall = async () => {
        await inTx(async (tx) =>
          setTestPaymentCall(tx, String((await asks(id))[0]?.operation_id), {
            ANSWERED_BY_A_READ: other,
          }),
        );
        await start(id);
      };
      fake.scripts.onboardPayee.script(account('acct_own_late'));
      expect((await appRejection(start(id))).code).toBe('COMMERCE_PAYEE_ONBOARDING_HELD');
      expect((await references(id)).map((one) => one.provider_payee_reference)).toEqual([other]);
      expect((await items(id)).map((item) => item.kind)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
      expect(fake.scripts.onboardPayee.callCount).toBe(1);
    });

    test('a call whose process stopped, past its lease: one item, nothing sent again', async () => {
      const id = company();
      fake.scripts.onboardPayee.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'onboardPayee'));
      await appRejection(start(id));
      await inTx(async (tx) =>
        setTestPaymentCall(tx, String((await asks(id))[0]?.operation_id), 'STALLED'),
      );
      expect((await appRejection(start(id))).code).toBe('COMMERCE_PAYEE_ONBOARDING_HELD');
      expect((await items(id)).map((item) => item.kind)).toEqual(['PROVIDER_OUTCOME_UNKNOWN']);
      expect(fake.scripts.onboardPayee.callCount).toBe(1);
    });

    test('a request while the first call is still on its way is asked to try again, and no item is opened', async () => {
      const id = company();
      let second: string | undefined;
      duringCall = async () => {
        second = (await appRejection(start(id))).code;
      };
      fake.scripts.onboardPayee.script(account(`acct_${randomUUID()}`));
      await start(id);
      expect(second).toBe('COMMERCE_PAYEE_ONBOARDING_UNAVAILABLE');
      expect(await items(id)).toEqual([]);
    });

    test('eight requests held at once share one item, and nothing is sent again', async () => {
      for (let round = 0; round < 3; round += 1) {
        const id = company();
        const calls = fake.scripts.onboardPayee.callCount;
        fake.scripts.onboardPayee.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'onboardPayee'));
        await appRejection(start(id));
        await inTx(async (tx) =>
          setTestPaymentCall(tx, String((await asks(id))[0]?.operation_id), 'STALLED'),
        );
        const settled = await Promise.allSettled(Array.from({ length: 8 }, () => start(id)));
        for (const one of settled) {
          expect(one).toMatchObject({
            status: 'rejected',
            reason: { code: 'COMMERCE_PAYEE_ONBOARDING_HELD' },
          });
        }
        expect(await items(id)).toHaveLength(1);
        expect(fake.scripts.onboardPayee.callCount).toBe(calls + 1);
      }
    });

    test('an ask resolved while its answer was lost needs no person: no item, and staff may try again', async () => {
      const id = company();
      duringCall = async () => {
        await rows(
          `UPDATE commerce.payee_onboarding_intents
              SET resolution = 'NOT_APPLIED', resolved_at = asked_at
            WHERE payee_organization_id = $1`,
          [id],
        );
      };
      fake.scripts.onboardPayee.script(fail(new Error('the answer was lost')));
      expect(await appRejection(start(id))).toMatchObject({
        code: 'COMMERCE_PAYEE_ONBOARDING_UNAVAILABLE',
        retryable: true,
      });
      expect(await items(id)).toEqual([]);
    });

    /** The first request's answer comes after its lease; another request opened the item meanwhile. */
    async function lateAnswer(answer: ReturnType<typeof account>, refusedBefore = false) {
      const id = company();
      if (refusedBefore) {
        fake.scripts.onboardPayee.script(scriptedFailure(PROVIDER_REJECTED, 'onboardPayee'));
        await appRejection(start(id));
        expect((await asks(id)).map((ask) => ask.resolution)).toEqual(['NOT_APPLIED']);
        expect(await items(id)).toEqual([]);
      }
      let second: string | undefined;
      duringCall = async () => {
        await inTx(async (tx) =>
          lapseTestPaymentCall(tx, String((await asks(id)).at(-1)?.operation_id)),
        );
        second = (await appRejection(start(id))).code;
      };
      fake.scripts.onboardPayee.script(answer);
      const first = await start(id).then(
        () => 'ANSWERED',
        (error: unknown) => (error as { code: string }).code,
      );
      expect(second).toBe('COMMERCE_PAYEE_ONBOARDING_HELD');
      return { id, first };
    }

    test('a late success is recorded beside the open item', async () => {
      const reference = `acct_${randomUUID()}`;
      const { id, first } = await lateAnswer(account(reference));
      expect(first).toBe('ANSWERED');
      expect((await references(id)).map((one) => one.provider_payee_reference)).toEqual([
        reference,
      ]);
      expect((await asks(id)).map((ask) => ask.resolution)).toEqual(['RECORDED']);
      expect((await items(id)).map((item) => item.status)).toEqual(['OPEN']);
      expect((await appRejection(start(id))).code).toBe('COMMERCE_PAYEE_ALREADY_ONBOARDED');
      expect(fake.scripts.onboardPayee.callCount).toBe(1);
    });

    test('the newest request decides: a plain refusal before it does not let a third request through', async () => {
      const { id } = await lateAnswer(scriptedFailure(PROVIDER_REJECTED, 'onboardPayee'), true);
      expect((await asks(id)).map((ask) => ask.resolution)).toEqual(['NOT_APPLIED', 'NOT_APPLIED']);
      expect((await appRejection(start(id))).code).toBe('COMMERCE_PAYEE_ONBOARDING_HELD');
      expect(await asks(id)).toHaveLength(2);
      expect(await items(id)).toHaveLength(1);
      expect(fake.scripts.onboardPayee.callCount).toBe(2);
    });

    test('a late rejection closes the ask, but nothing new is sent while the item is open', async () => {
      const { id, first } = await lateAnswer(scriptedFailure(PROVIDER_REJECTED, 'onboardPayee'));
      expect(first).toBe('COMMERCE_PAYEE_ONBOARDING_UNAVAILABLE');
      for (let ask = 0; ask < 2; ask += 1) {
        expect((await appRejection(start(id))).code).toBe('COMMERCE_PAYEE_ONBOARDING_HELD');
      }
      expect((await asks(id)).map((ask) => ask.resolution)).toEqual(['NOT_APPLIED']);
      expect(await items(id)).toHaveLength(1);
      expect(fake.scripts.onboardPayee.callCount).toBe(1);
      // a staff member closes it, and the company may be asked for again (G-COM-002-11 b)
      const [open] = await items(id);
      await inTx((tx) =>
        app.commands.resolveUnmatchedReconciliationItem(tx, {
          actor: person(staff),
          reconciliationItemId: open?.id,
          reason: 'the provider refused it',
          expectedVersion: 1,
        }),
      );
      fake.scripts.onboardPayee.script(account(`acct_${randomUUID()}`));
      await start(id);
      expect((await asks(id)).map((ask) => ask.resolution)).toEqual(['NOT_APPLIED', 'RECORDED']);
    });

    test('the id claimed with another request (MISMATCH): a stable code, one item, nothing sent', async () => {
      const id = company();
      fake.scripts.onboardPayee.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'onboardPayee'));
      await appRejection(start(id));
      await inTx(async (tx) =>
        setTestPaymentCall(tx, String((await asks(id))[0]?.operation_id), 'OTHER_REQUEST'),
      );
      expect((await appRejection(start(id))).code).toBe('COMMERCE_PAYEE_ONBOARDING_HELD');
      expect((await items(id)).map((item) => item.kind)).toEqual(['PROVIDER_CALL_MISMATCH']);
      expect(fake.scripts.onboardPayee.callCount).toBe(1);
    });
  });

  describe('the company has its account, and an older request is still open (an older version of the server)', () => {
    const items = (id: string) =>
      rows<{ id: string; kind: string; version: number }>(
        `SELECT i.id, i.kind, i.version FROM commerce.reconciliation_items i
           JOIN commerce.reconciliation_item_operations o ON o.reconciliation_item_id = i.id
           JOIN commerce.payee_onboarding_intents a ON a.operation_id = o.operation_id
          WHERE a.payee_organization_id = $1 ORDER BY i.detected_at, i.id`,
        [id],
      );
    const has = (id: string, reference: string) =>
      inTx((tx) =>
        payeeReferenceRepository.recordPayeeReference(tx, {
          payeeOrganizationId: id,
          provider: fake.providers.provider,
          providerPayeeReference: reference,
          recordedAt: world.now,
        }),
      );
    const recordedOnly = async (id: string) =>
      (await references(id)).map((row) => row.provider_payee_reference);
    const lost = () => fail(new Error('the answer was lost'));
    const notTaken = () => scriptedFailure(PROVIDER_UNAVAILABLE, 'onboardPayee');
    const callIs = async (id: string, state: Parameters<typeof setTestPaymentCall>[2]) =>
      inTx(async (tx) => setTestPaymentCall(tx, String((await asks(id))[0]?.operation_id), state));

    test.each([
      { name: 'was never sent', ends: 'NOT_APPLIED', told: [] },
      { name: 'was not taken', answer: notTaken, ends: 'NOT_APPLIED', told: [] },
      {
        name: 'made the same account',
        answer: notTaken,
        made: 'acct_own',
        ends: 'RECORDED',
        told: [],
      },
      {
        name: 'made a second account',
        answer: notTaken,
        made: 'acct_spare',
        ends: 'RECORDED',
        told: ['CONFIRMATION_REQUIRED'],
      },
      {
        name: 'stopped on its way',
        answer: notTaken,
        stalled: true,
        ends: 'RECORDED',
        told: ['CONFIRMATION_REQUIRED'],
      },
      {
        name: 'is with a person already',
        answer: lost,
        ends: 'RECORDED',
        told: ['PROVIDER_OUTCOME_UNKNOWN'],
      },
    ])('one that $name: ended, never sent, a person hears once', async (older) => {
      const id = company();
      const own = `acct_own_${id.slice(0, 12)}`;
      const { provider } = fake.providers;
      if (older.answer === undefined) {
        await inTx((tx) =>
          payeeOnboardingIntentRepository.recordOnboardingIntent(tx, {
            operationId: randomUUID(),
            payeeOrganizationId: id,
            provider,
            askedByUserId: randomUUID(),
            askedAt: world.now,
          }),
        );
      } else {
        fake.scripts.onboardPayee.script(older.answer());
        await appRejection(start(id));
      }
      if (older.stalled === true) await callIs(id, 'STALLED');
      if (older.made !== undefined) {
        await callIs(id, { ANSWERED_BY_A_READ: `${older.made}_${id.slice(0, 12)}` });
      }
      const calls = fake.scripts.onboardPayee.callCount;
      await has(id, own);
      // the second time nothing is open any more
      for (let press = 0; press < 2; press += 1) {
        expect(await appRejection(start(id))).toMatchObject({
          code: 'COMMERCE_PAYEE_ALREADY_ONBOARDED',
        });
      }
      expect(fake.scripts.onboardPayee.callCount).toBe(calls);
      expect((await asks(id)).map((ask) => ask.resolution)).toEqual([older.ends]);
      expect(await recordedOnly(id)).toEqual([own]);
      const opened = await items(id);
      expect(opened.map((item) => item.kind)).toEqual(older.told);
      const closed = (await audit(id)).filter((e) => e.action === 'payee.onboarding.close');
      expect(closed).toHaveLength(1);

      const renew = () => {
        fake.scripts.getPayeeStatus.script(succeed({ status: 'PENDING', occurredAt: AT }));
        fake.scripts.createOnboardingAddress.script(
          succeed({ url: ADDRESS, expiresAt: VALID_UNTIL }),
        );
        return inContext(() =>
          app.payeeOnboarding.renewAddress({
            actor: person(staff),
            payeeOrganizationId: id,
            reason: 'the address ran out',
          }),
        );
      };
      // the new item holds nothing back: the company gets another setup address at once
      if (older.answer !== lost) expect((await renew()).onboarding.url).toBe(ADDRESS);
      for (const item of opened) {
        await inTx((tx) =>
          app.commands.resolveUnmatchedReconciliationItem(tx, {
            actor: person(randomUUID()),
            reconciliationItemId: item.id,
            reason: 'the spare account stands unused',
            expectedVersion: item.version,
          }),
        );
      }
      if (older.answer === lost) expect((await renew()).onboarding.url).toBe(ADDRESS);
      await appRejection(start(id));
      expect(await items(id)).toHaveLength(older.told.length);
    });

    test('another account is recorded while this one is on its way: nobody gets the address of the second', async () => {
      const id = company();
      const own = `acct_own_${id.slice(0, 12)}`;
      let meanwhile: string | undefined;
      duringCall = async () => {
        await has(id, own);
        // the call may still be answered: its ask is left to it
        meanwhile = (await appRejection(start(id))).code;
        expect((await asks(id)).map((ask) => ask.resolution)).toEqual([null]);
        expect(await items(id)).toEqual([]);
      };
      fake.scripts.onboardPayee.script(account(`acct_spare_${id.slice(0, 12)}`));
      const refused = await appRejection(start(id));
      expect(meanwhile).toBe('COMMERCE_PAYEE_ALREADY_ONBOARDED');
      expect(refused).toMatchObject({ code: 'COMMERCE_PAYEE_ALREADY_ONBOARDED' });
      expect(JSON.stringify(refused)).not.toContain(ADDRESS);
      expect((await asks(id)).map((ask) => ask.resolution)).toEqual(['RECORDED']);
      expect(await recordedOnly(id)).toEqual([own]);
      expect((await items(id)).map((item) => item.kind)).toEqual(['CONFIRMATION_REQUIRED']);
    });
  });

  test('rejected: the ask closes NOT_APPLIED and the next request asks anew under a new id', async () => {
    const id = company();
    fake.scripts.onboardPayee.script(
      scriptedFailure(PROVIDER_REJECTED, 'onboardPayee'),
      account('acct_five'),
    );
    expect((await appRejection(start(id))).code).toBe('COMMERCE_PAYEE_ONBOARDING_UNAVAILABLE');
    expect((await asks(id)).map((ask) => ask.resolution)).toEqual(['NOT_APPLIED']);
    await start(id);
    const sent = fake.sentOperationIds('onboardPayee');
    expect(sent).toHaveLength(2);
    expect(sent[1]).not.toBe(sent[0]);
    expect((await asks(id)).map((ask) => ask.resolution).sort()).toEqual([
      'NOT_APPLIED',
      'RECORDED',
    ]);
    expect((await audit(id)).map((event) => event.action).sort()).toEqual([
      'payee.onboarding.ask',
      'payee.onboarding.ask',
      'payee.onboarding.close',
      'payee.onboarding.record',
    ]);
  });

  test('an account created whose answer was never recorded (a crash) is recorded from the call record, without a second send and without an address (PC-8)', async () => {
    const id = company();
    fake.scripts.onboardPayee.script(
      scriptedFailure(PROVIDER_UNAVAILABLE, 'onboardPayee'),
      account('acct_six'),
    );
    await appRejection(start(id));
    const [open] = await asks(id);
    if (open === undefined) throw new Error('no ask');
    // the earlier process sent the ask and stopped before Commerce recorded the answer
    const outcome = await callPaymentProvider(
      db(),
      fake.providers,
      {
        operation: 'onboardPayee',
        input: { operationId: open.operation_id, payeeOrganizationId: id },
      },
      { correlationId: 'crash', cancellation: NEVER_CANCELLED },
    );
    expect(outcome).toMatchObject({ kind: 'RESULT', result: { status: 'SUCCEEDED' } });
    expect(await references(id)).toEqual([]);
    const answered = await start(id);
    expect(answered).toEqual({
      payee_organization_id: id,
      provider: fake.providers.provider,
      onboarding: null,
    });
    expect(fake.scripts.onboardPayee.callCount).toBe(2);
    expect(await references(id)).toEqual([
      expect.objectContaining({ provider_payee_reference: 'acct_six' }),
    ]);
    expect((await asks(id)).map((ask) => ask.resolution)).toEqual(['RECORDED']);
  });

  test('a provider that answers no hosted address answers onboarding null', async () => {
    const id = company();
    fake.scripts.onboardPayee.script(account('acct_seven', null));
    expect((await start(id)).onboarding).toBeNull();
    expect(await references(id)).toHaveLength(1);
  });

  test('a member of the company is refused before any write or provider call; a member of another is not', async () => {
    const id = company();
    const member = randomUUID();
    world.memberships.set(member, [randomUUID(), id]);
    expect((await appRejection(start(id, { as: member }))).code).toBe(
      'COMMERCE_ACTOR_NOT_PERMITTED',
    );
    expect(await asks(id)).toEqual([]);
    expect(await readAuditEvents(db(), { actorId: member })).toEqual([]);
    expect(fake.scripts.onboardPayee.callCount).toBe(0);
    world.memberships.set(member, [randomUUID()]);
    fake.scripts.onboardPayee.script(account(`acct_${randomUUID()}`));
    expect((await start(id, { as: member })).onboarding).not.toBeNull();
  });

  test('every refusal comes before any write or provider call', async () => {
    const id = company();
    const unknown = randomUUID();
    const nothing = async (payee: string) => {
      expect(await asks(payee)).toEqual([]);
      expect(await references(payee)).toEqual([]);
      expect(await audit(payee)).toEqual([]);
    };
    expect(await appRejection(start(unknown))).toMatchObject({
      code: 'COMMERCE_PAYEE_NOT_FOUND',
      status: 404,
    });
    await nothing(unknown);
    for (const reason of [undefined, '', '   ', 'x'.repeat(501), 'a\u0000b', 7]) {
      expect(await appRejection(start(id, { reason }))).toMatchObject({
        code: 'COMMERCE_REQUEST_INVALID',
        details: { fields: ['reason'] },
      });
    }
    expect(await appRejection(start('not-a-uuid'))).toMatchObject({
      code: 'COMMERCE_REQUEST_INVALID',
      details: { fields: ['organization_id'] },
    });
    supplyDown = true;
    expect((await appRejection(start(id))).code).toBe('COMMERCE_PORT_UNAVAILABLE');
    supplyDown = false;
    expect((await appRejection(start(id, { on: compose({ noSupply: true }) }))).code).toBe(
      'COMMERCE_PORT_UNAVAILABLE',
    );
    const asked = supplyAsked;
    expect((await appRejection(start(id, { on: compose({ noProvider: true }) }))).code).toBe(
      'COMMERCE_PROVIDER_NOT_CONFIGURED',
    );
    // no provider: refused before another domain is read
    expect(supplyAsked).toBe(asked);
    await expect(
      app.payeeOnboarding.start({
        actor: { type: 'system' },
        payeeOrganizationId: id,
        reason: 'r',
      }),
    ).rejects.toBeInstanceOf(TypeError);
    await nothing(id);
    expect(fake.scripts.onboardPayee.callCount).toBe(0);
  });

  describe('how far the setup is, for the staff page (FIX-OPSW-008)', () => {
    const read = (id: unknown, options: { as?: string; on?: CommerceApplication } = {}) =>
      inContext(() =>
        (options.on ?? app).payeeOnboarding.read({
          actor: person(options.as ?? staff),
          payeeOrganizationId: id,
        }),
      );
    const stateOf = async (id: string, on?: CommerceApplication) => {
      const answer = await read(id, on === undefined ? {} : { on });
      // the company and the state, never the account
      expect(Object.keys(answer).sort()).toEqual([
        'addresses_available',
        'payee_organization_id',
        'state',
      ]);
      expect(answer.payee_organization_id).toBe(id);
      return answer.state;
    };

    test('from no request to the account: an open request is repeated, and one account is made', async () => {
      const id = company();
      expect(await stateOf(id)).toBe('NOT_STARTED');
      // the read writes nothing and asks nobody
      expect(await asks(id)).toEqual([]);
      expect(await audit(id)).toEqual([]);
      fake.scripts.onboardPayee.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'onboardPayee'));
      await appRejection(start(id));
      expect(await stateOf(id)).toBe('STARTED');
      fake.scripts.onboardPayee.script(account('acct_state'));
      await start(id);
      expect(await stateOf(id)).toBe('HAS_ACCOUNT');
      expect((await appRejection(start(id))).code).toBe('COMMERCE_PAYEE_ALREADY_ONBOARDED');
      expect(new Set(fake.sentOperationIds('onboardPayee')).size).toBe(1);
      expect(await references(id)).toHaveLength(1);
      // no provider was asked for it
      expect(fake.scripts.getPayeeStatus.callCount).toBe(0);
    });

    test('a request the provider refused for good is over: it can be started anew', async () => {
      const id = company();
      fake.scripts.onboardPayee.script(scriptedFailure(PROVIDER_REJECTED, 'onboardPayee'));
      await appRejection(start(id));
      expect(await stateOf(id)).toBe('NOT_STARTED');
    });

    test('an unclear request needs a person first, as the start says', async () => {
      const id = company();
      fake.scripts.onboardPayee.script(fail(new Error('the answer was lost')));
      await appRejection(start(id));
      expect(await stateOf(id)).toBe('NEEDS_PERSON');
      expect((await appRejection(start(id))).code).toBe('COMMERCE_PAYEE_ONBOARDING_HELD');
    });

    test('a second account that is saved and nobody was told of yet needs a person too (G-COM-002-28)', async () => {
      const id = company();
      const other = `acct_${randomUUID()}`;
      const operation = async () => String((await asks(id))[0]?.operation_id);
      duringCall = async () => {
        const operationId = await operation();
        await inTx((tx) => setTestPaymentCall(tx, operationId, { ANSWERED_BY_A_READ: other }));
        await start(id);
      };
      fake.scripts.onboardPayee.script(account('acct_told_late'));
      await appRejection(start(id));
      expect(await stateOf(id)).toBe('NEEDS_PERSON');
      // the item is closed: the account that is recorded is the one that counts
      await rows(
        `UPDATE commerce.reconciliation_items 
              SET status = 'RESOLVED', resolved_at = detected_at, resolved_by_user_id = $2
            WHERE id IN
           (SELECT reconciliation_item_id FROM commerce.reconciliation_item_operations WHERE operation_id = $1)`,
        [await operation(), randomUUID()],
      );
      expect(await stateOf(id)).toBe('HAS_ACCOUNT');
      const operationId = await operation();
      await inTx((tx) => saveUncomparedReference(tx, operationId, 'acct_a_third'));
      expect(await stateOf(id)).toBe('NEEDS_PERSON');
    });

    test('where no account can be made: NOT_AVAILABLE, unless the company has its account', async () => {
      const [without, withAccount] = [company(), company()];
      fake.scripts.onboardPayee.script(account('acct_before'));
      await start(withAccount);
      fake = createScriptedPaymentProvider({ onboardsPayees: false });
      const withheld = compose();
      expect(await stateOf(without, withheld)).toBe('NOT_AVAILABLE');
      expect(await stateOf(withAccount, withheld)).toBe('HAS_ACCOUNT');
      // and no new address either, so the page does not offer what can only be refused
      expect((await read(withAccount, { on: withheld })).addresses_available).toBe(false);
      expect((await read(withAccount)).addresses_available).toBe(true);
      expect(await stateOf(without, compose({ noProvider: true }))).toBe('NOT_AVAILABLE');
    });

    test('refused as the start is: an unknown company, a member of it, and a company that cannot be looked up', async () => {
      const id = company();
      const member = randomUUID();
      world.memberships.set(member, [id]);
      expect((await appRejection(read(id, { as: member }))).code).toBe(
        'COMMERCE_ACTOR_NOT_PERMITTED',
      );
      expect((await appRejection(read(randomUUID()))).code).toBe('COMMERCE_PAYEE_NOT_FOUND');
      expect(await appRejection(read('not-a-uuid'))).toMatchObject({
        code: 'COMMERCE_REQUEST_INVALID',
        details: { fields: ['organization_id'] },
      });
      supplyDown = true;
      expect((await appRejection(read(id))).code).toBe('COMMERCE_PORT_UNAVAILABLE');
    });
  });

  describe('how far the setup is, for the company itself (FIX-CON-013)', () => {
    const own = async (id: string, on: CommerceApplication = app) => {
      const answer = await inContext(() => on.payeeOnboarding.readOwn(id));
      // the company, the state and a time: never the account, a person, an item or a reason
      expect(Object.keys(answer).sort()).toEqual([
        'contractor_id',
        'next_step',
        'provider_answered_at',
        'state',
      ]);
      expect(answer.contractor_id).toBe(id);
      return { state: answer.state, at: answer.provider_answered_at, next: answer.next_step };
    };
    /** An answer of the provider, asked for so many minutes ago. */
    const answered = (id: string, status: string, minutesAgo: number) =>
      rows(
        `INSERT INTO commerce.payee_status_readings (id, payee_provider_reference_id, status, asked_at)
         SELECT $1, r.id, $3, clock_timestamp() - $4 * interval '1 minute'
           FROM commerce.payee_provider_references r WHERE r.payee_organization_id = $2`,
        [randomUUID(), id, status, minutesAgo],
      );
    const askedAt = async (id: string) =>
      (
        await rows<{ at: Date }>(
          `SELECT s.asked_at AS at FROM commerce.payee_status_readings s
             JOIN commerce.payee_provider_references r ON r.id = s.payee_provider_reference_id
            WHERE r.payee_organization_id = $1 ORDER BY s.asked_at DESC LIMIT 1`,
          [id],
        )
      )[0]?.at.toISOString();

    test('from no request to an account without an answer; it writes nothing and asks nobody', async () => {
      const id = company();
      expect(await own(id)).toEqual({ state: 'NOT_STARTED', at: null, next: 'START' });
      expect(await asks(id)).toEqual([]);
      fake.scripts.onboardPayee.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'onboardPayee'));
      await appRejection(start(id));
      // the provider did not take it: the company itself can go on
      expect(await own(id)).toEqual({ state: 'BEING_PREPARED', at: null, next: 'START' });
      fake.scripts.onboardPayee.script(account('acct_own'));
      await start(id);
      expect(await own(id)).toEqual({ state: 'DETAILS_NEEDED', at: null, next: 'ADDRESS' });
      expect(fake.scripts.getPayeeStatus.callCount).toBe(0);
    });

    test('a request that needs a person reads the same as one on its way, and offers nothing: the company is not told', async () => {
      const id = company();
      fake.scripts.onboardPayee.script(fail(new Error('the answer was lost')));
      await appRejection(start(id));
      expect(await own(id)).toEqual({ state: 'BEING_PREPARED', at: null, next: null });
    });

    test('a recorded account with an open item reads as being prepared, whatever the provider answered', async () => {
      const id = company();
      const operation = async () => String((await asks(id))[0]?.operation_id);
      // another account was recorded while this request was on its way: a person has the item
      duringCall = async () => {
        const operationId = await operation();
        await inTx((tx) =>
          setTestPaymentCall(tx, operationId, { ANSWERED_BY_A_READ: `acct_${randomUUID()}` }),
        );
        await start(id);
      };
      fake.scripts.onboardPayee.script(account(`acct_${randomUUID()}`));
      await appRejection(start(id));
      await answered(id, 'ACTIVE', 1);
      expect(await references(id)).toHaveLength(1);
      expect(await own(id)).toEqual({ state: 'BEING_PREPARED', at: null, next: null });
      const closed = await rows(
        `UPDATE commerce.reconciliation_items
            SET status = 'RESOLVED', resolved_at = detected_at, resolved_by_user_id = $2
          WHERE status = 'OPEN' AND id IN
         (SELECT reconciliation_item_id FROM commerce.reconciliation_item_operations WHERE operation_id = $1)
          RETURNING id`,
        [await operation(), randomUUID()],
      );
      expect(closed).toHaveLength(1);
      expect((await own(id)).state).toBe('READY');
    });

    test("the provider's newest answer decides, however old it is, and its time is beside it", async () => {
      const id = company();
      fake.scripts.onboardPayee.script(account('acct_answers'));
      await start(id);
      await answered(id, 'PENDING', 60 * 24 * 40);
      expect(await own(id)).toEqual({
        state: 'DETAILS_NEEDED',
        at: await askedAt(id),
        next: 'ADDRESS',
      });
      await answered(id, 'ACTIVE', 60 * 24 * 30);
      expect(await own(id)).toEqual({ state: 'READY', at: await askedAt(id), next: null });
      // a restricted account reads as one with details missing: the company finds the cause at the provider
      await answered(id, 'RESTRICTED', 60);
      expect(await own(id)).toEqual({
        state: 'DETAILS_NEEDED',
        at: await askedAt(id),
        next: 'ADDRESS',
      });
      // Fixora's own setting: nothing the company can do, so nothing is asked of it
      await answered(id, 'AUTOMATIC_PAYOUTS', 30);
      expect(await own(id)).toEqual({ state: 'BEING_PREPARED', at: null, next: null });
      // an older answer that is written later changes nothing
      await answered(id, 'ACTIVE', 45);
      expect((await own(id)).state).toBe('BEING_PREPARED');
      expect(fake.scripts.getPayeeStatus.callCount).toBe(0);
    });

    test("another company's account and answer are not read", async () => {
      const [mine, theirs] = [company(), company()];
      fake.scripts.onboardPayee.script(account('acct_theirs'));
      await start(theirs);
      await answered(theirs, 'ACTIVE', 1);
      expect(await own(mine)).toEqual({ state: 'NOT_STARTED', at: null, next: 'START' });
      expect((await own(theirs)).state).toBe('READY');
    });

    test('where no account can be made: NOT_AVAILABLE, unless the company has its account', async () => {
      const [without, withAccount] = [company(), company()];
      fake.scripts.onboardPayee.script(account('acct_kept'));
      await start(withAccount);
      await answered(withAccount, 'ACTIVE', 1);
      fake = createScriptedPaymentProvider({ onboardsPayees: false });
      const withheld = compose();
      expect(await own(without, withheld)).toEqual({
        state: 'NOT_AVAILABLE',
        at: null,
        next: null,
      });
      expect((await own(withAccount, withheld)).state).toBe('READY');
      // an account that still needs details, where no address can be made: nothing is offered
      await answered(withAccount, 'PENDING', 0);
      expect(await own(withAccount, withheld)).toMatchObject({
        state: 'DETAILS_NEEDED',
        next: null,
      });
      expect(await own(withAccount)).toMatchObject({ state: 'DETAILS_NEEDED', next: 'ADDRESS' });
      expect((await own(withAccount, compose({ noProvider: true }))).state).toBe('NOT_AVAILABLE');
    });

    test('a company id that is none is refused', async () => {
      expect(
        await appRejection(inContext(() => app.payeeOnboarding.readOwn('not-a-uuid'))),
      ).toMatchObject({ code: 'COMMERCE_REQUEST_INVALID', details: { fields: ['contractor_id'] } });
    });
  });
});
