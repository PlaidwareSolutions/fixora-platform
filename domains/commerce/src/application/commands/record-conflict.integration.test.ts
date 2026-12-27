import { randomUUID } from 'node:crypto';

import { PROVIDER_REJECTED, PROVIDER_UNAVAILABLE } from '@fixora/platform-adapters';
import type { Database, Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import {
  type MarketplacePayoutProvider,
  type PaymentGateway,
  registerPaymentProviders,
} from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  fail,
  keptCallAnswers,
  lapseTestPaymentCall,
  scriptedFailure,
  setTestPaymentCall,
  succeed,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { CommerceApplication } from '../../contracts/application.js';
import { useTestDatabase } from '../../infrastructure/repositories/commerce.test-support.js';
import { RECONCILE_PAYMENTS_ACTOR } from './actors.js';
import {
  type World,
  STAFF,
  composeFor,
  newWorld,
  person,
  seedJob,
  seedPayeeReference,
} from './application.test-support.js';

/**
 * G-COM-002-28 (`docs/implementation/G-COM-002-28-plan.md`) on a real PostgreSQL with the scripted
 * provider: the provider named two different customer records, or two company accounts, for one
 * request, and the server stops before anyone was told. After the restart a person is told, once;
 * nothing is chosen, nothing is sent and nothing is removed at the provider.
 */
const MADE_AT = new Date('2026-12-24T09:59:58.000Z');

type Recovery = 'LOOK' | 'CONFIRM' | 'REPEAT';
/** One request for a record, as each command sees it. */
/** A confirmation by a person who names no time: they saw no record. */
type Untimed = 'CONFIRM, NO TIME';

interface Party {
  /** The ordinary request that creates the record; it always ends in a refusal or a later step. */
  readonly ask: (app: CommerceApplication) => Promise<unknown>;
  readonly recover: (app: CommerceApplication, action: Recovery | Untimed) => Promise<string>;
  readonly close: (itemId: string, version: number) => Promise<unknown>;
  readonly operationId: () => Promise<string>;
  readonly stored: () => Promise<readonly string[]>;
  readonly resolution: () => Promise<string | null | undefined>;
}

describe.each([
  {
    record: 'a customer record',
    create: 'createCustomerReference',
    find: 'findCustomerReferences',
  },
  { record: 'a company account', create: 'onboardPayee', find: 'findPayees' },
] as const)('G-COM-002-28: two different answers about $record', ({ create, find }) => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inContext = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, work);
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    inContext(() => handle.inTx(work));
  const rows = async <R>(sql: string, params: readonly unknown[] = []): Promise<R[]> =>
    inTx(async (tx: Transaction) => (await tx.query(sql, params as never)).rows as R[]);

  let world: World;
  let fake: ScriptedPaymentProvider;
  /** The server that may stop. */
  let app: CommerceApplication;
  /** Another server, or the same one after its restart. It never stops. */
  let other: CommerceApplication;
  /** What happens elsewhere while the next provider call of `app` is on its way. */
  let duringCall: (() => Promise<unknown>) | undefined;
  /** What happens elsewhere after that many commits of `app` that follow the provider's answer. */
  let afterAnswer: { commits: number; readonly work: () => Promise<unknown> } | undefined;
  let answered: boolean;
  let stopped: boolean;

  beforeEach(() => {
    world = newWorld();
    fake = createScriptedPaymentProvider();
    duringCall = undefined;
    afterAnswer = undefined;
    answered = false;
    stopped = false;
    const watched = (port: object, name: string) => {
      const method = (port as Record<string, (...a: unknown[]) => unknown>)[name]?.bind(port);
      return async (...args: unknown[]) => {
        const meanwhile = duringCall;
        duringCall = undefined;
        await meanwhile?.();
        answered = true;
        return method?.(...args);
      };
    };
    const { gateway, payouts } = fake;
    const [watchedGateway, watchedPayouts] = (
      create === 'onboardPayee'
        ? [
            gateway,
            {
              ...payouts,
              provider: payouts.provider,
              [create]: watched(payouts, create),
              [find]: watched(payouts, find),
            },
          ]
        : [
            {
              ...gateway,
              provider: gateway.provider,
              [create]: watched(gateway, create),
              [find]: watched(gateway, find),
            },
            payouts,
          ]
    ) as [PaymentGateway, MarketplacePayoutProvider];
    const transaction: Database['transaction'] = async (work) => {
      if (stopped) throw new Error('the server stopped');
      const value = await db().transaction(work);
      if (answered && afterAnswer !== undefined && (afterAnswer.commits -= 1) === 0) {
        const { work: elsewhere } = afterAnswer;
        afterAnswer = undefined;
        await elsewhere();
      }
      return value;
    };
    const options = { payeeCompanies: { contractorExists: () => Promise.resolve(true) } };
    app = composeFor(
      Object.freeze({ ...db(), transaction }),
      world,
      registerPaymentProviders({ gateway: watchedGateway, payouts: watchedPayouts }),
      options,
    );
    other = composeFor(db(), world, fake.providers, options);
  });

  /** The server stops after that many commits that follow the provider's answer. */
  const stopAfterAnswer = (commits: number): void => {
    afterAnswer = {
      commits,
      work: () => {
        stopped = true;
        return Promise.resolve();
      },
    };
  };

  const reference = () =>
    create === 'onboardPayee' ? `acct_${randomUUID()}` : `acct_payee/cus_${randomUUID()}`;
  const names = (value: string): void => {
    if (create === 'onboardPayee') {
      fake.scripts.onboardPayee.script(
        succeed({
          payeeReference: value,
          onboarding: { url: 'https://provider.example/onboard', expiresAt: MADE_AT },
          occurredAt: MADE_AT,
        }),
      );
    } else {
      fake.scripts.createCustomerReference.script(
        succeed({ customerReference: value, occurredAt: MADE_AT }),
      );
    }
  };
  const lists = (...values: string[]): void => {
    fake.scripts[find].script(
      succeed(values.map((value) => ({ reference: value, occurredAt: MADE_AT }))),
    );
  };

  async function party(): Promise<Party> {
    const recovery = (action: Recovery | Untimed, reconciliationItemId: string) => ({
      actor: person(STAFF),
      reconciliationItemId,
      action: action === 'CONFIRM, NO TIME' ? ('CONFIRM' as const) : action,
      reason: 'they called',
      expectedVersion: 1,
      ...(action === 'CONFIRM' ? { providerCreatedAt: MADE_AT.toISOString() } : {}),
    });
    const closing = (reconciliationItemId: string, expectedVersion: number) => ({
      actor: person(STAFF),
      reconciliationItemId,
      reason: 'looked at the provider',
      expectedVersion,
    });
    const lost = async (operationId: string) =>
      (await itemsOf(operationId)).find((item) => item.kind === 'PROVIDER_OUTCOME_UNKNOWN')?.id ??
      '';
    if (create === 'onboardPayee') {
      const company = randomUUID();
      const ask = async () =>
        (
          await rows<{ operation_id: string; resolution: string | null }>(
            'SELECT operation_id, resolution FROM commerce.payee_onboarding_intents WHERE payee_organization_id = $1',
            [company],
          )
        )[0];
      const operationId = async () => (await ask())?.operation_id ?? '';
      return {
        ask: (on) =>
          inContext(() =>
            on.payeeOnboarding.start({
              actor: person(randomUUID()),
              payeeOrganizationId: company,
              reason: 'the company asked to be paid',
            }),
          ),
        recover: async (on, action) => {
          const itemId = await lost(await operationId());
          return (await inContext(() => on.payeeAccounts.recover(recovery(action, itemId)))).result;
        },
        close: (itemId, version) =>
          inTx((tx) =>
            other.commands.resolveUnmatchedReconciliationItem(tx, closing(itemId, version)),
          ),
        operationId,
        stored: async () =>
          (
            await rows<{ reference: string }>(
              'SELECT provider_payee_reference AS reference FROM commerce.payee_provider_references WHERE payee_organization_id = $1',
              [company],
            )
          ).map((row) => row.reference),
        resolution: async () => (await ask())?.resolution,
      };
    }
    const job = seedJob(world);
    await inTx((tx) => seedPayeeReference(tx, job, fake.providers.provider));
    const payment = await inTx((tx) =>
      other.commands.createPayment(tx, {
        actor: person(job.payerUserId),
        workOrderId: job.workOrderId,
      }),
    );
    const paymentId = payment.data.payment.id;
    const ask = async () =>
      (
        await rows<{ operation_id: string; resolution: string | null }>(
          'SELECT operation_id, resolution FROM commerce.customer_reference_intents WHERE payer_user_id = $1',
          [job.payerUserId],
        )
      )[0];
    const operationId = async () => (await ask())?.operation_id ?? '';
    return {
      ask: (on) =>
        inContext(() => on.paymentEntry.prepare({ actor: person(job.payerUserId), paymentId })),
      recover: async (on, action) => {
        const itemId = await lost(await operationId());
        return (
          await inContext(() =>
            on.customerRecords.recover({ ...recovery(action, itemId), paymentId }),
          )
        ).result;
      },
      close: (itemId, version) =>
        inTx((tx) =>
          other.commands.resolveReconciliationItem(tx, { ...closing(itemId, version), paymentId }),
        ),
      operationId,
      stored: async () =>
        (
          await rows<{ reference: string }>(
            'SELECT provider_customer_reference AS reference FROM commerce.customer_payment_profile_references WHERE payer_user_id = $1',
            [job.payerUserId],
          )
        ).map((row) => row.reference),
      resolution: async () => (await ask())?.resolution,
    };
  }

  const itemsOf = (operationId: string) =>
    rows<{ id: string; kind: string; status: string; version: number }>(
      `SELECT i.id, i.kind, i.status, i.version FROM commerce.reconciliation_items i
         JOIN commerce.reconciliation_item_operations o ON o.reconciliation_item_id = i.id
        WHERE o.operation_id = $1 ORDER BY i.detected_at, i.created_at, i.id`,
      [operationId],
    );
  const shown = async (one: Party) =>
    (await itemsOf(await one.operationId())).map(({ kind, status }) => `${kind} ${status}`);
  const conflictOf = async (one: Party) => {
    const found = (await itemsOf(await one.operationId())).find(
      (item) => item.kind === 'PROVIDER_ANSWER_CONFLICT',
    );
    if (found === undefined) throw new Error('nobody was told');
    return found;
  };
  /** Whether each saved answer of the request was dealt with. */
  const kept = async (one: Party) => {
    const operationId = await one.operationId();
    return inTx((tx) => keptCallAnswers(tx, operationId));
  };
  /** A run of the background job on the restarted server, after its margin. */
  const sweep = async (on: CommerceApplication = other) =>
    (await on.jobs.reconcilePayments({ now: new Date(Date.now() + 11 * 60_000) })).outcomes;
  const sent = () => fake.scripts[create].callCount;

  /**
   * The request's answer takes longer than its lease. Meanwhile staff find `first` and confirm it; it
   * is stored. Then the late answer names `late`.
   */
  async function answeredTwice(one: Party, first: string, late: string) {
    duringCall = async () => {
      const operationId = await one.operationId();
      await inTx((tx) => lapseTestPaymentCall(tx, operationId));
      await expect(one.ask(other)).rejects.toThrow();
      lists(first);
      expect(await one.recover(other, 'CONFIRM')).toBe('RECORDED');
    };
    names(late);
    await one.ask(app).catch(() => undefined);
  }

  test('the late answer names another one and the server stops: after the restart a person is told, once', async () => {
    const one = await party();
    const [first, late] = [reference(), reference()];
    stopAfterAnswer(1);
    await answeredTwice(one, first, late);
    expect(stopped).toBe(true);
    expect(await shown(one)).toEqual(['PROVIDER_OUTCOME_UNKNOWN RESOLVED']);
    world.recorded.length = 0;

    expect(await sweep()).toMatchObject({ answer_item_conflict: 1 });
    const told = ['PROVIDER_OUTCOME_UNKNOWN RESOLVED', 'PROVIDER_ANSWER_CONFLICT OPEN'];
    expect(await shown(one)).toEqual(told);
    // announced as every other item, by the job
    expect(world.recorded).toEqual([
      expect.objectContaining({
        actor: RECONCILE_PAYMENTS_ACTOR,
        facts: [
          {
            kind: 'RECONCILIATION_ITEM_OPENED',
            reconciliationItemId: (await conflictOf(one)).id,
          },
        ],
      }),
    ]);
    expect(await sweep()).toEqual({});
    expect(await shown(one)).toEqual(told);
    // nothing was chosen, and nothing was sent
    expect(await one.stored()).toEqual([first]);
    expect(sent()).toBe(1);

    // closed by a person: no later run opens it again
    const { id, version } = await conflictOf(one);
    await one.close(id, version);
    expect(await sweep()).toEqual({});
    expect((await shown(one)).at(-1)).toBe('PROVIDER_ANSWER_CONFLICT RESOLVED');
  });

  test('without a stop the person is told at once, and the job adds nothing', async () => {
    const one = await party();
    await answeredTwice(one, reference(), reference());
    const told = ['PROVIDER_OUTCOME_UNKNOWN RESOLVED', 'PROVIDER_ANSWER_CONFLICT OPEN'];
    expect(await shown(one)).toEqual(told);
    expect(await kept(one)).toEqual([true]);
    expect(await sweep()).toEqual({});
    expect(await shown(one)).toEqual(told);
  });

  test('the late answer names the very same one: nobody is told', async () => {
    const one = await party();
    const same = reference();
    await answeredTwice(one, same, same);
    expect(await kept(one)).toEqual([]);
    expect(await sweep()).toEqual({});
    expect(await shown(one)).toEqual(['PROVIDER_OUTCOME_UNKNOWN RESOLVED']);
  });

  test('the job told a person, who closed the item, before the slow server went on: no second item', async () => {
    const one = await party();
    afterAnswer = {
      commits: 1,
      work: async () => {
        expect(await sweep()).toMatchObject({ answer_item_conflict: 1 });
        const { id, version } = await conflictOf(one);
        await one.close(id, version);
      },
    };
    await answeredTwice(one, reference(), reference());
    expect(await shown(one)).toEqual([
      'PROVIDER_OUTCOME_UNKNOWN RESOLVED',
      'PROVIDER_ANSWER_CONFLICT RESOLVED',
    ]);
  });

  test('two runs of the job read the same list, and a person closed the item of the first: the second opens none', async () => {
    const one = await party();
    stopAfterAnswer(1);
    await answeredTwice(one, reference(), reference());
    stopped = false;
    afterAnswer = {
      // the lists of holds and charges, of payouts, and of these records
      commits: create === 'onboardPayee' ? 4 : 3,
      work: async () => {
        expect(await sweep()).toMatchObject({ answer_item_conflict: 1 });
        const { id, version } = await conflictOf(one);
        await one.close(id, version);
      },
    };
    expect(await sweep(app)).toMatchObject({ answer_already_compared: 1 });
    expect(await shown(one)).toEqual([
      'PROVIDER_OUTCOME_UNKNOWN RESOLVED',
      'PROVIDER_ANSWER_CONFLICT RESOLVED',
    ]);
  });

  test('the job waits while somebody works on the same request, so a record is never stored past it', async () => {
    const one = await party();
    stopAfterAnswer(1);
    await answeredTwice(one, reference(), reference());
    const operationId = await one.operationId();
    const table =
      create === 'onboardPayee' ? 'payee_onboarding_intents' : 'customer_reference_intents';
    let run: Promise<unknown> | undefined;
    await inTx(async (tx) => {
      await tx.query(`SELECT 1 FROM commerce.${table} WHERE operation_id = $1 FOR UPDATE`, [
        operationId,
      ]);
      const progress = { ended: false };
      run = sweep().finally(() => {
        progress.ended = true;
      });
      const waits = async () => {
        // a transaction reads the activity once and keeps it
        await tx.query('SELECT pg_stat_clear_snapshot()');
        return (
          (
            await tx.query(
              "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE $1",
              [`%${table}%`],
            )
          ).rows.length > 0
        );
      };
      while (!progress.ended && !(await waits())) {
        await new Promise((next) => setTimeout(next, 10));
      }
      expect(progress.ended).toBe(false);
    });
    expect(await run).toMatchObject({ answer_item_conflict: 1 });
  });

  test('the slow server and two runs of the job at the same moment: one item', async () => {
    for (let round = 0; round < 6; round += 1) {
      const one = await party();
      answered = false;
      let runs: Promise<unknown> | undefined;
      afterAnswer = {
        commits: 1,
        work: () => {
          runs = Promise.all([sweep(), sweep()]);
          return Promise.resolve();
        },
      };
      await answeredTwice(one, reference(), reference());
      await runs;
      expect(await shown(one)).toEqual([
        'PROVIDER_OUTCOME_UNKNOWN RESOLVED',
        'PROVIDER_ANSWER_CONFLICT OPEN',
      ]);
      expect(await kept(one)).toEqual([true]);
    }
  });

  test('the first answer comes while the same request is on its way again, and the second names another one: neither is stored, and a person is told', async () => {
    const one = await party();
    duringCall = async () => {
      const operationId = await one.operationId();
      await inTx((tx) => lapseTestPaymentCall(tx, operationId));
      await expect(one.ask(other)).rejects.toThrow();
      // the repeat goes out; only then does the first answer arrive, and its server stops
      await new Promise<void>((arrived) => {
        repeated = one.recover(repeater(arrived), 'REPEAT');
      });
    };
    let repeated: Promise<string> | undefined;
    let finish: (() => void) | undefined;
    const repeater = (onItsWay: () => void): CommerceApplication => {
      const port = (create === 'onboardPayee' ? fake.payouts : fake.gateway) as unknown as Record<
        string,
        (...a: unknown[]) => unknown
      >;
      const slow = async (...args: unknown[]) => {
        onItsWay();
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        return port[create]?.(...args);
      };
      const wrapped = { ...port, provider: fake.gateway.provider, [create]: slow };
      return composeFor(
        db(),
        world,
        registerPaymentProviders(
          (create === 'onboardPayee'
            ? { gateway: fake.gateway, payouts: wrapped }
            : { gateway: wrapped, payouts: fake.payouts }) as never,
        ),
        { payeeCompanies: { contractorExists: () => Promise.resolve(true) } },
      );
    };
    names(reference());
    stopAfterAnswer(1);
    await expect(one.ask(app)).rejects.toThrow();
    names(reference());
    finish?.();
    expect(await repeated).toBe('CONFLICT');
    expect(await shown(one)).toEqual([
      'PROVIDER_OUTCOME_UNKNOWN RESOLVED',
      'PROVIDER_ANSWER_CONFLICT OPEN',
    ]);
    expect(await one.stored()).toEqual([]);
    expect(await one.resolution()).toBeNull();
    expect(sent()).toBe(2);
    expect(await sweep()).toEqual({});
  });

  test('a person confirms the one they found, the request was answered with another meanwhile, and the server stops: neither is stored, and a person is told', async () => {
    for (const goesOn of ['the person confirms again', 'the job runs'] as const) {
      const one = await party();
      fake.scripts[create].script(fail(new Error('the answer was lost')));
      await expect(one.ask(other)).rejects.toThrow();
      const operationId = await one.operationId();
      const found = reference();
      lists(found);
      duringCall = () =>
        inTx((tx) => setTestPaymentCall(tx, operationId, { ANSWERED_BY_A_READ: reference() }));
      answered = false;
      stopped = false;
      stopAfterAnswer(2);
      await expect(one.recover(app, 'CONFIRM')).rejects.toThrow('the server stopped');
      expect(await shown(one)).toEqual(['PROVIDER_OUTCOME_UNKNOWN OPEN']);

      if (goesOn === 'the job runs') {
        expect(await sweep()).toMatchObject({ answer_item_conflict: 1 });
        expect(await shown(one)).toContain('PROVIDER_ANSWER_CONFLICT OPEN');
      }
      lists(found);
      expect(await one.recover(other, 'CONFIRM')).toBe('CONFLICT');
      expect(await shown(one)).toEqual([
        'PROVIDER_OUTCOME_UNKNOWN RESOLVED',
        'PROVIDER_ANSWER_CONFLICT OPEN',
      ]);
      expect(await one.stored()).toEqual([]);
      expect(await one.resolution()).toBeNull();
      expect(await sweep()).toEqual({});
    }
  });

  /**
   * The request's own answer names `own` and is stored by its server, or (`saved`) that server stops
   * before it stores it. The item about the unclear answer is open; `meanwhile` runs before the answer.
   */
  async function answeredFirst(
    one: Party,
    own: string,
    saved: boolean,
    meanwhile: () => Promise<unknown> = () => Promise.resolve(),
  ) {
    duringCall = async () => {
      const operationId = await one.operationId();
      await inTx((tx) => lapseTestPaymentCall(tx, operationId));
      await expect(one.ask(other)).rejects.toThrow();
      await meanwhile();
    };
    names(own);
    if (saved) stopAfterAnswer(1);
    await one.ask(app).catch(() => undefined);
    expect(stopped).toBe(saved);
    // the lease was only made to lapse for the test; the answer was applied
    expect(await one.stored()).toEqual(saved ? [] : [own]);
  }

  test.each([false, true])(
    'staff saw one, then the request itself answers with another (its server stopped: %s): confirming tells a person and keeps both',
    async (saved) => {
      const one = await party();
      const [own, found] = [reference(), reference()];
      await answeredFirst(one, own, saved, async () => {
        lists(found);
        expect(await one.recover(other, 'LOOK')).toBe('FOUND');
      });
      if (!saved) {
        // the request has ended: only what the person saw is still compared
        for (const action of ['LOOK', 'REPEAT', 'CONFIRM, NO TIME'] as const) {
          await expect(one.recover(other, action)).rejects.toMatchObject({
            details: { reason: 'RESOLVED' },
          });
        }
      }
      lists(found);
      expect(await one.recover(other, 'CONFIRM')).toBe('CONFLICT');
      expect(await shown(one)).toEqual([
        'PROVIDER_OUTCOME_UNKNOWN RESOLVED',
        'PROVIDER_ANSWER_CONFLICT OPEN',
      ]);
      // what was stored stays; nothing new is stored, and nothing was sent
      expect(await one.stored()).toEqual(saved ? [] : [own]);
      expect(await kept(one)).toEqual([true]);
      expect(sent()).toBe(1);
      expect(await sweep()).toEqual({});
    },
  );

  test.each([
    ['only the other one', false],
    ['both', true],
  ])(
    'the request is answered and stored while the list is on its way, and the list names %s: a person is told',
    async (_, both) => {
      const one = await party();
      const [own, found] = [reference(), reference()];
      // the person's own search is the slow one here
      fake.scripts[create].script(fail(new Error('the answer was lost')));
      await expect(one.ask(other)).rejects.toThrow();
      const operationId = await one.operationId();
      duringCall = async () => {
        await inTx((tx) => setTestPaymentCall(tx, operationId, { ANSWERED_BY_A_READ: own }));
        expect(await one.recover(other, 'REPEAT')).toBe('RECORDED');
      };
      if (both) lists(own, found);
      else lists(found);
      expect(await one.recover(app, 'CONFIRM')).toBe('CONFLICT');
      expect(await shown(one)).toEqual([
        'PROVIDER_OUTCOME_UNKNOWN RESOLVED',
        'PROVIDER_ANSWER_CONFLICT OPEN',
      ]);
      expect(await one.stored()).toEqual([own]);
      expect(await kept(one)).toEqual([true]);
      expect(await sweep()).toEqual({});
    },
  );

  test('staff saw the very one the request then answered with: confirming ends the item, and nobody is told', async () => {
    for (const saved of [false, true]) {
      const one = await party();
      answered = false;
      stopped = false;
      const own = reference();
      await answeredFirst(one, own, saved);
      lists(own);
      expect(await one.recover(other, 'CONFIRM')).toBe('RECORDED');
      expect(await one.stored()).toEqual([own]);
      expect(await kept(one)).toEqual([]);
      expect(await shown(one)).toEqual(['PROVIDER_OUTCOME_UNKNOWN RESOLVED']);
    }
  });

  test('the request was answered and the list cannot be read: nothing is stored or closed', async () => {
    const one = await party();
    await answeredFirst(one, reference(), true);
    fake.scripts[find].script(scriptedFailure(PROVIDER_UNAVAILABLE, find));
    expect(await one.recover(other, 'CONFIRM')).toBe('UNREADABLE');
    expect(await shown(one)).toEqual(['PROVIDER_OUTCOME_UNKNOWN OPEN']);
    expect(await one.stored()).toEqual([]);
  });

  test('a late refusal names no second one: nobody is told, with or without a stop', async () => {
    for (const stops of [false, true]) {
      const one = await party();
      answered = false;
      stopped = false;
      const first = reference();
      duringCall = async () => {
        const operationId = await one.operationId();
        await inTx((tx) => lapseTestPaymentCall(tx, operationId));
        await expect(one.ask(other)).rejects.toThrow();
        lists(first);
        expect(await one.recover(other, 'CONFIRM')).toBe('RECORDED');
      };
      fake.scripts[create].script(scriptedFailure(PROVIDER_REJECTED, create));
      if (stops) stopAfterAnswer(1);
      await one.ask(app).catch(() => undefined);
      expect(await sweep()).toEqual({});
      expect(await shown(one)).toEqual(['PROVIDER_OUTCOME_UNKNOWN RESOLVED']);
      expect(await one.stored()).toEqual([first]);
    }
  });

  test.runIf(create === 'onboardPayee')(
    'no setup address is given while a second account is saved and nobody was told',
    async () => {
      const one = await party();
      stopAfterAnswer(1);
      await answeredTwice(one, reference(), reference());
      const [ask] = await rows<{ id: string }>(
        'SELECT payee_organization_id AS id FROM commerce.payee_onboarding_intents WHERE operation_id = $1',
        [await one.operationId()],
      );
      fake.scripts.getPayeeStatus.script(succeed({ status: 'PENDING', occurredAt: MADE_AT }));
      await expect(
        inContext(() =>
          other.payeeOnboarding.renewAddress({
            actor: person(STAFF),
            payeeOrganizationId: ask?.id,
            reason: 'the address ran out',
          }),
        ),
      ).rejects.toMatchObject({ code: 'COMMERCE_PAYEE_ONBOARDING_HELD' });
      expect(fake.scripts.getPayeeStatus.callCount).toBe(0);
      expect(await sweep()).toMatchObject({ answer_item_conflict: 1 });
    },
  );

  test('a stored answer is not taken before a saved, different one was dealt with: the person who confirms is told first', async () => {
    const one = await party();
    const found = reference();
    duringCall = async () => {
      const operationId = await one.operationId();
      await inTx((tx) => lapseTestPaymentCall(tx, operationId));
      await expect(one.ask(other)).rejects.toThrow();
      // settled by what staff found, and that server stopped before it stored it
      await inTx((tx) => setTestPaymentCall(tx, operationId, { ANSWERED_BY_A_READ: found }));
    };
    names(reference());
    stopAfterAnswer(1);
    await expect(one.ask(app)).rejects.toThrow('the server stopped');
    lists(found);
    expect(await one.recover(other, 'CONFIRM')).toBe('CONFLICT');
    expect(await one.stored()).toEqual([]);
    expect(await shown(one)).toEqual([
      'PROVIDER_OUTCOME_UNKNOWN RESOLVED',
      'PROVIDER_ANSWER_CONFLICT OPEN',
    ]);
    expect(await sweep()).toEqual({});
  });

  test('the answer names one that another request holds, and the server stops: a person is told although nobody asks again', async () => {
    const holder = await party();
    const taken = reference();
    names(taken);
    await holder.ask(other).catch(() => undefined);
    expect(await holder.stored()).toEqual([taken]);
    const one = await party();
    names(taken);
    stopAfterAnswer(1);
    await expect(one.ask(app)).rejects.toThrow('the server stopped');
    expect(await sweep()).toMatchObject({ answer_item_conflict: 1 });
    expect(await shown(one)).toEqual(['PROVIDER_ANSWER_CONFLICT OPEN']);
    expect(await one.stored()).toEqual([]);
    expect(await sweep()).toEqual({});
  });

  test('the item cannot be opened: the run says so, and the next one tries again', async () => {
    const one = await party();
    stopAfterAnswer(1);
    await answeredTwice(one, reference(), reference());
    let broken = true;
    const transaction: Database['transaction'] = (work) =>
      db().transaction((tx) =>
        work(
          Object.freeze({
            ...tx,
            query: (sql: string, params?: readonly unknown[]) =>
              broken && sql.includes('INSERT INTO commerce.reconciliation_items')
                ? Promise.reject(new Error('the database is away'))
                : tx.query(sql, params as never),
          }) as Transaction,
        ),
      );
    const failing: Database = Object.freeze({ ...db(), transaction });
    const again = composeFor(failing, world, fake.providers);
    expect(await sweep(again)).toMatchObject({ answer_failed: 1 });
    expect(await kept(one)).toEqual([false]);
    broken = false;
    expect(await sweep(again)).toMatchObject({ answer_item_conflict: 1 });
    expect(await shown(one)).toContain('PROVIDER_ANSWER_CONFLICT OPEN');
  });
});
