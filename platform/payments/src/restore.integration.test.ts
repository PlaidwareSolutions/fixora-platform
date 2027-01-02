import { randomUUID } from 'node:crypto';

import { money } from '@fixora/money';
import { NEVER_CANCELLED, PROVIDER_OUTCOME_UNKNOWN } from '@fixora/platform-adapters';
import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type PaymentCallRequest,
  callPaymentProvider,
  claimPaymentCall,
  isPaymentCallInLease,
  resolvePaymentCall,
} from './calls.js';
import { isPaymentProviderFact } from './facts.js';
import type { PaymentFactSubject } from './ports.js';
import { rejoinPaymentFact } from './reads.js';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  paymentWebhookData,
  recordTestWebhookReceipt,
  scriptedFailure,
  succeed,
  verifiedPaymentWebhook,
} from './testing.js';
import {
  type RecordedWebhookFact,
  heldOperationIdOf,
  readPaymentWebhook,
  restoreRecordedWebhookFact,
  settleFromRecordedEvent,
} from './webhook-facts.js';

/**
 * FIX-COM-004 Part 3 (plan P3-D2, P3-D7; ADR-0019 PC-7 as amended 2026-12-01) against a real
 * PostgreSQL: a fact rebuilt from the owning domain's record of a verified webhook only with the
 * platform receipt, with the match run again and the person flag recomputed, origin the webhook; and
 * the lease-aware read. Test amounts and references only. Fails closed without `DATABASE_URL`.
 */
const UNSET =
  'DATABASE_URL must name the dedicated integration-test database (postgres://...); the FIX-COM-004 Part 3 suite fails closed without it';

function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') throw new Error(UNSET);
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}; ${UNSET}`);
  return outcome.value;
}

const CONTEXT = { correlationId: 'com004-p3-integration', cancellation: NEVER_CANCELLED };
const USD = (minor: bigint) => money(minor, 'USD');
const PROVIDER_TIME = new Date('2026-12-01T09:59:58.000Z');
const EVENT_TIME = new Date('2026-12-01T09:59:59.000Z');

describe('FIX-COM-004 Part 3: restoreRecordedWebhookFact and the lease-aware read', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };

  beforeAll(async () => {
    const logger = createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: createMemorySink(),
    });
    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger,
    });
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  const capture = (amount: bigint, operationId: string = randomUUID()): PaymentCallRequest => ({
    operation: 'capture',
    input: {
      operationId,
      authorizationReference: 'pi_1',
      amount: USD(amount),
      platformFee: USD(0n),
    },
  });
  const refund = (amount: bigint, operationId: string = randomUUID()): PaymentCallRequest => ({
    operation: 'refund',
    input: { operationId, captureReference: 'ch_1', amount: USD(amount) },
  });
  const answer = (providerReference: string, amount: bigint) =>
    succeed({
      status: 'SUCCEEDED',
      providerReference,
      amount: USD(amount),
      occurredAt: PROVIDER_TIME,
    });
  const run = (fake: ScriptedPaymentProvider, call: PaymentCallRequest) =>
    callPaymentProvider(db(), fake.providers, call, CONTEXT);
  const receipt = (eventId: string, provider = 'scripted') =>
    db().transaction((tx) => recordTestWebhookReceipt(tx, provider, eventId));
  const restore = (record: RecordedWebhookFact) =>
    db().transaction((tx) => restoreRecordedWebhookFact(tx, record));
  const recorded = (
    eventId: string,
    over: Partial<RecordedWebhookFact> & { readonly subject: PaymentFactSubject },
  ): RecordedWebhookFact => ({
    provider: 'scripted',
    eventId,
    outcome: 'CONFIRMED',
    providerReference: null,
    amount: USD(500n),
    occurredAt: EVENT_TIME,
    echoedOperationId: null,
    namedRequest: null,
    dispute: null,
    ...over,
  });
  const lapse = (operationId: string) =>
    adm().rows(
      "UPDATE platform.payment_provider_calls SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE operation_id = $1",
      [operationId],
    );

  test('condition 1: without the platform receipt nothing is rebuilt; with it, a minted fact of origin PROVIDER_EVENT (condition 3)', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.refund.script(answer('re_p3_1', 400n));
    const call = refund(400n);
    await run(fake, call);
    const record = recorded('evt_p3_receipt', {
      subject: 'REFUND',
      providerReference: 're_p3_1',
      amount: USD(400n),
    });
    expect(await restore(record)).toBeNull();
    // a receipt of another source does not count
    await receipt('evt_p3_receipt', 'other');
    expect(await restore(record)).toBeNull();
    await receipt('evt_p3_receipt');
    const fact = await restore(record);
    expect(fact).not.toBeNull();
    expect(isPaymentProviderFact(fact)).toBe(true);
    expect(fact).toMatchObject({
      subject: 'REFUND',
      outcome: 'CONFIRMED',
      providerReference: 're_p3_1',
      origin: { kind: 'PROVIDER_EVENT', source: 'payments.scripted', eventId: 'evt_p3_receipt' },
      ask: { kind: 'RECORDED', operationId: call.input.operationId, joinedBy: 'REFERENCE' },
      needsConfirmation: false,
    });
    expect(fact?.occurredAt).toEqual(EVENT_TIME);
  });

  test('condition 2: the match is run again; a fact held at receipt joins once its call answered', async () => {
    const fake = createScriptedPaymentProvider();
    const call = capture(500n);
    const record = recorded('evt_p3_held', {
      subject: 'CAPTURE',
      providerReference: 'ch_p3_held',
      echoedOperationId: call.input.operationId,
    });
    await receipt('evt_p3_held');
    const before = await restore(record);
    expect(before?.ask).toEqual({ kind: 'HELD' });
    // a fact still held keeps the operation id the provider echoed
    expect(before === null ? null : heldOperationIdOf(before)).toBe(call.input.operationId);
    fake.scripts.capture.script(answer('ch_p3_held', 500n));
    await run(fake, call);
    const after = await restore(record);
    expect(after?.ask).toMatchObject({
      kind: 'RECORDED',
      operationId: call.input.operationId,
      joinedBy: 'OPERATION_ID',
    });
    expect(after?.needsConfirmation).toBe(false);
  });

  test('condition 2: a capture without the echoed operation id never joins by its reference alone', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(answer('ch_p3_ref', 500n));
    await run(fake, capture(500n));
    await receipt('evt_p3_ref');
    const fact = await restore(
      recorded('evt_p3_ref', { subject: 'CAPTURE', providerReference: 'ch_p3_ref' }),
    );
    expect(fact?.ask).toEqual({ kind: 'HELD' });
    expect(fact === null ? 'x' : heldOperationIdOf(fact)).toBeNull();
  });

  test('G-COM-002-20: what a payout names in its own data never joins it, and stops a join it disagrees with, now and later', async () => {
    const fake = createScriptedPaymentProvider();
    const operationId = randomUUID();
    const reference = `po_${operationId.slice(0, 8)}`;
    const paid = async (
      over: { named?: string; operationId?: string; providerReference?: string },
      eventId = `evt_${randomUUID()}`,
    ) => {
      const verified = await verifiedPaymentWebhook(
        eventId,
        paymentWebhookData({
          subject: 'PAYOUT_PAID',
          outcome: 'CONFIRMED',
          providerReference: over.providerReference ?? reference,
          amount: USD(500n),
          occurredAt: EVENT_TIME,
          ...(over.operationId === undefined ? {} : { operationId: over.operationId }),
          ...(over.named === undefined
            ? {}
            : { named: { request: over.named, account: 'acct_1' } }),
        }),
      );
      return db().transaction((tx) => readPaymentWebhook(tx, verified, 'scripted'));
    };
    // no call yet: the name alone joins nothing
    const early = await paid({ named: operationId });
    expect(early.fact.ask).toEqual({ kind: 'HELD' });
    expect(early.named).toEqual({ request: operationId, account: 'acct_1' });
    // nor is it believed against the key, also while no call of the key is recorded
    const torn = await paid({ named: operationId, operationId: randomUUID() });
    expect(torn.fact.ask).toEqual({ kind: 'HELD' });
    // it is told as the data has it: the domain that knows both requests decides what to keep
    expect(torn.named?.request).toBe(operationId);

    fake.scripts.createPayout.script(answer(reference, 500n));
    await run(fake, {
      operation: 'createPayout',
      input: { operationId, payeeReference: 'acct_1', amount: USD(500n) },
    });
    // the recorded call holds the reference: it joins, unless the data names another request
    const joined = { kind: 'RECORDED', operationId, joinedBy: 'REFERENCE' };
    expect((await paid({})).fact.ask).toMatchObject(joined);
    expect((await paid({ named: operationId })).fact.ask).toMatchObject(joined);
    const again = (fact: typeof early.fact) =>
      db().transaction((tx) => rejoinPaymentFact(tx, fact));
    expect((await again(early.fact)).ask).toMatchObject(joined);
    const unknown = await paid({ named: operationId, providerReference: 'po_unknown' });
    expect(unknown.fact.ask).toEqual({ kind: 'HELD' });
    for (const [over, what] of [
      [{ named: randomUUID() }, 'another request'],
      [{ named: 'UNCLEAR' }, 'no request'],
      [{ named: randomUUID(), operationId }, 'another request than the key'],
    ] as const) {
      const doubted = await paid(over);
      expect(doubted.fact.ask, what).toEqual({ kind: 'HELD' });
      expect(doubted.named?.request, what).toBe(over.named);
      expect((await again(doubted.fact)).ask, what).toEqual({ kind: 'HELD' });
    }

    // the sweep judges the kept record the same way
    await receipt('evt_named');
    const kept = (namedRequest: string | null, echoedOperationId: string | null = null) =>
      restore(
        recorded('evt_named', {
          subject: 'PAYOUT_PAID',
          providerReference: reference,
          namedRequest,
          echoedOperationId,
        }),
      );
    expect((await kept(null))?.ask).toMatchObject(joined);
    expect((await kept(operationId))?.ask).toMatchObject(joined);
    expect((await kept('UNCLEAR'))?.ask).toEqual({ kind: 'HELD' });
    expect((await kept('UNCLEAR', operationId))?.ask).toEqual({ kind: 'HELD' });
    const other = await kept(randomUUID());
    expect(other?.ask).toEqual({ kind: 'HELD' });
    if (other !== null) expect((await again(other)).ask).toEqual({ kind: 'HELD' });
    await expect(kept('nope')).rejects.toThrow(TypeError);
  });

  test('condition 2: needsConfirmation is recomputed from the row it joins now (a lost answer needs a person)', async () => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
    const call = capture(500n);
    await run(fake, call);
    await receipt('evt_p3_lost');
    const record = recorded('evt_p3_lost', {
      subject: 'CAPTURE',
      providerReference: 'ch_p3_lost',
      echoedOperationId: call.input.operationId,
    });
    const fact = await restore(record);
    expect(fact).toMatchObject({
      ask: { kind: 'RECORDED', operationId: call.input.operationId },
      needsConfirmation: true,
    });
    // the restored fact re-settles a lost settlement, idempotently (third review Maj3)
    if (fact === null) throw new Error('no fact');
    expect(await settleFromRecordedEvent(db(), fact)).toBe('SETTLED');
    expect(await settleFromRecordedEvent(db(), fact)).toBe('NOT_OPEN');
    // restored again, it still needs a person: the row is now settled by the event
    expect((await restore(record))?.needsConfirmation).toBe(true);
  });

  test('a dispute has no ask; a decline and an unknown fact are restored as kept', async () => {
    await receipt('evt_p3_dispute');
    expect(
      (
        await restore(
          recorded('evt_p3_dispute', { subject: 'DISPUTE', providerReference: 'dp_p3_1' }),
        )
      )?.ask,
    ).toEqual({ kind: 'NONE' });
    await receipt('evt_p3_unknown');
    expect(
      await restore(
        recorded('evt_p3_unknown', { subject: 'REFUND', outcome: 'UNKNOWN', amount: null }),
      ),
    ).toMatchObject({ outcome: 'UNKNOWN', amount: null, ask: { kind: 'HELD' } });
    await receipt('evt_p3_decline');
    expect(
      await restore(
        recorded('evt_p3_decline', { subject: 'REFUND', outcome: 'DECLINED', amount: null }),
      ),
    ).toMatchObject({ outcome: 'DECLINED' });
  });

  test('a record no recorder could have written is refused before any read', async () => {
    await receipt('evt_p3_bad');
    const bad: readonly Partial<RecordedWebhookFact>[] = [
      { amount: null }, // a confirmation without an amount was kept UNKNOWN
      { amount: USD(0n) },
      { provider: 'Not A Label' },
      { eventId: '' },
      { echoedOperationId: 'not-a-uuid' },
      { occurredAt: new Date(Number.NaN) },
      { providerReference: 'has space' },
      { outcome: 'SETTLED' as never },
      { subject: 'NOPE' as never },
    ];
    for (const over of bad) {
      await expect(
        restore(recorded('evt_p3_bad', { subject: 'REFUND', ...over } as never)),
        JSON.stringify(over),
      ).rejects.toThrow(TypeError);
    }
  });

  test('G-COM-004-4: isPaymentCallInLease is true only for a call in flight within its lease', async () => {
    const fake = createScriptedPaymentProvider();
    const call = capture(500n);
    const inLease = (id: string) => db().transaction((tx) => isPaymentCallInLease(tx, id));
    expect(await inLease(call.input.operationId)).toBe(false);
    await db().transaction((tx) =>
      claimPaymentCall(tx, { provider: fake.providers.provider, call }),
    );
    expect(await inLease(call.input.operationId)).toBe(true);
    await lapse(call.input.operationId);
    expect(await inLease(call.input.operationId)).toBe(false);
    const answered = capture(500n);
    fake.scripts.capture.script(answer('ch_p3_lease', 500n));
    await run(fake, answered);
    expect(await inLease(answered.input.operationId)).toBe(false);
    await expect(db().transaction((tx) => isPaymentCallInLease(tx, 'nope'))).rejects.toThrow(
      TypeError,
    );
  });

  test('G-COM-005-2: a restored dispute carries the stage and the charge its webhook stated; no other fact may', async () => {
    await receipt('evt_early_dispute');
    const dispute = { stage: 'OPENED', disputedReference: 'pi_early' } as const;
    const fact = await restore(
      recorded('evt_early_dispute', { subject: 'DISPUTE', providerReference: 'dp_early', dispute }),
    );
    expect(fact).toMatchObject({ subject: 'DISPUTE', ask: { kind: 'NONE' }, dispute });
    for (const bad of [
      recorded('evt_early_dispute', { subject: 'REFUND', dispute }),
      recorded('evt_early_dispute', {
        subject: 'DISPUTE',
        dispute: { stage: 'WON' as never, disputedReference: null },
      }),
      recorded('evt_early_dispute', {
        subject: 'DISPUTE',
        dispute: { stage: 'OPENED', disputedReference: 'a b' },
      }),
      recorded('evt_early_dispute', { subject: 'DISPUTE', dispute: undefined as never }),
    ]) {
      await expect(restore(bad)).rejects.toThrow(TypeError);
    }
  });

  test('review m-1, m-8: the restore takes a transaction only; the settlement and the bound read refuse a caller transaction', async () => {
    const record = recorded('evt_p3_guard', { subject: 'REFUND', providerReference: 're_g' });
    await expect(restoreRecordedWebhookFact(db() as never, record)).rejects.toThrow(TypeError);
    const fake = createScriptedPaymentProvider();
    fake.scripts.capture.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'capture'));
    const call = capture(500n);
    await run(fake, call);
    await receipt('evt_p3_guard_lost');
    const fact = await restore(
      recorded('evt_p3_guard_lost', {
        subject: 'CAPTURE',
        providerReference: 'ch_guard',
        echoedOperationId: call.input.operationId,
      }),
    );
    if (fact === null) throw new Error('no fact');
    await expect(db().transaction(() => settleFromRecordedEvent(db(), fact))).rejects.toThrow(
      /must not run inside/,
    );
    await expect(
      db().transaction(() =>
        resolvePaymentCall(db(), fake.providers, call.input.operationId, CONTEXT),
      ),
    ).rejects.toThrow(/must not run inside/);
    expect(fake.scripts.getPaymentStatus.callCount).toBe(0);
    // outside a transaction both run
    expect(await settleFromRecordedEvent(db(), fact)).toBe('SETTLED');
  });
});
