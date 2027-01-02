import { basisPoints } from '@fixora/money';
import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

import type { Transaction } from '@fixora/platform-database';

import {
  PROVIDER,
  appRejection,
  at,
  constraintOf,
  createPayment,
  later,
  newId,
  refusal,
  rejection,
  usd,
  useTestDatabase,
} from './commerce.test-support.js';
import { checkFailureRepository } from './check-failure-repository.js';
import { intentRepository } from './intent-repository.js';
import { operationRepository } from './operation-repository.js';
import { payeeReferenceRepository } from './payout-release-repository.js';
import {
  customerPaymentProfileRepository as profiles,
  providerEventRepository as events,
  reconciliationRepository as items,
} from './records-repositories.js';

/**
 * AC-2 of FIX-COM-001 against a real PostgreSQL: the reconciliation item (OD-W6-25 option A), the
 * normalised provider event (invariant 3; decision D-13), the customer payment profile reference
 * (OD-W6-18 option A; D-15) and the domain operation key (D-16).
 */
describe('FIX-COM-001: the record repositories', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });
  const raw = (sql: string, params: unknown[] = []) =>
    inTx((tx) => tx.query(sql, params as never[]));

  describe('provider event facts (FIX-COM-004 Part 2, P2-D2; migration 0092)', () => {
    const eventOf = (providerEventId: string) =>
      inTx((tx) =>
        events.recordProviderEvent(tx, {
          provider: PROVIDER,
          providerEventId,
          eventKind: 'CAPTURE_CONFIRMED',
          occurredAt: at,
          receivedAt: later(1),
        }),
      );
    const held = (providerEventId: string) => ({
      providerEventId,
      subject: 'CAPTURE',
      outcome: 'CONFIRMED' as const,
      amount: usd(12_550n),
      echoedOperationId: newId(),
      namedRequest: null,
      payeeProviderReferenceId: null,
      ask: { kind: 'HELD' as const },
      dispute: null,
      needsConfirmation: false,
      disposition: 'HELD' as const,
      reconciliationItemId: null,
      recordedAt: later(2),
    });

    test('written once with its event, read back unchanged, append only', async () => {
      const event = await eventOf(`evt_${newId()}`);
      const fact = await inTx((tx) => events.recordProviderEventFact(tx, held(event.id)));
      expect(fact).toEqual({
        ...held(event.id),
        echoedOperationId: fact.echoedOperationId,
        storedOrder: expect.any(Number) as number,
      });
      expect(await inTx((tx) => events.loadProviderEventFact(tx, event.id))).toEqual(fact);
      expect(
        await refusal(inTx((tx) => events.recordProviderEventFact(tx, held(event.id)))),
      ).toEqual({ code: 'COMMERCE_WRITE_CONFLICT', constraint: 'provider_event_facts_pkey' });
      for (const sql of [
        "UPDATE commerce.provider_event_facts SET disposition = 'KEPT' WHERE provider_event_id = $1",
        'DELETE FROM commerce.provider_event_facts WHERE provider_event_id = $1',
      ]) {
        expect(constraintOf(await rejection(raw(sql, [event.id]))), sql).toBe(
          'provider_event_facts_append_only',
        );
      }
      // the amounts row is refused by its trigger; the fact table also by the amounts' foreign key
      // (and, since FIX-COM-004 Part 3, the sweep record's)
      expect(
        constraintOf(
          await rejection(
            raw(
              'TRUNCATE commerce.provider_event_fact_sweep_failures, commerce.provider_event_fact_sweeps, commerce.provider_event_fact_amounts, commerce.provider_event_facts',
            ),
          ),
        ),
      ).toMatch(/^provider_event_fact(s|_amounts|_sweeps|_sweep_failures)_append_only$/);
    });

    test("a joined ask keeps its operation id and amount; the shape rules are the schema's", async () => {
      const event = await eventOf(`evt_${newId()}`);
      const operationId = newId();
      const joined = {
        ...held(event.id),
        echoedOperationId: null,
        ask: { kind: 'RECORDED' as const, operationId },
        disposition: 'KEPT' as const,
      };
      expect(await inTx((tx) => events.recordProviderEventFact(tx, joined))).toMatchObject({
        ask: { kind: 'RECORDED', operationId },
        amount: usd(12_550n),
      });
      // a held disposition with a joined ask, and a confirmation with no amount, are refused
      for (const bad of [
        { ...held(''), disposition: 'KEPT' as const },
        { ...held(''), subject: 'DISPUTE' },
      ]) {
        const other = await eventOf(`evt_${newId()}`);
        expect(
          (
            await refusal(
              inTx((tx) =>
                events.recordProviderEventFact(tx, { ...bad, providerEventId: other.id }),
              ),
            )
          ).code,
        ).toBe('COMMERCE_WRITE_REJECTED');
      }
      await expect(
        inTx((tx) =>
          events.recordProviderEventFact(tx, { ...held(event.id), disposition: 'LOST' as never }),
        ),
      ).rejects.toThrow(TypeError);
      // ADR-0019 PC-7: a confirmation without the provider's amount is refused before any write
      await expect(
        inTx((tx) => events.recordProviderEventFact(tx, { ...held(event.id), amount: null })),
      ).rejects.toThrow(TypeError);
      // the amount is its own append-only row
      expect(
        constraintOf(
          await rejection(
            raw(
              'UPDATE commerce.provider_event_fact_amounts SET amount_minor = 1 WHERE provider_event_id = $1',
              [event.id],
            ),
          ),
        ),
      ).toBe('provider_event_fact_amounts_append_only');
    });
    test('Part 3 (P3-D3): a joined ask keeps whether the provider echoed its operation id', async () => {
      const operationId = newId();
      for (const echoed of [true, false, null]) {
        const event = await eventOf(`evt_${newId()}`);
        const fact = await inTx((tx) =>
          events.recordProviderEventFact(tx, {
            ...held(event.id),
            echoedOperationId: null,
            ask: { kind: 'RECORDED', operationId, echoed },
            disposition: 'APPLIED',
          }),
        );
        expect(fact.ask).toEqual({ kind: 'RECORDED', operationId, echoed });
      }
      // the schema keeps it on a joined ask only
      const other = await eventOf(`evt_${newId()}`);
      await inTx((tx) => events.recordProviderEventFact(tx, held(other.id)));
      expect((await inTx((tx) => events.loadProviderEventFact(tx, other.id)))?.ask).toEqual({
        kind: 'HELD',
      });
      expect(
        constraintOf(
          await rejection(
            raw(
              `INSERT INTO commerce.provider_event_facts (provider_event_id, subject, outcome,
                 ask_kind, needs_confirmation, disposition, recorded_at, ask_operation_echoed)
               VALUES ($1, 'DISPUTE', 'CONFIRMED', 'NONE', false, 'KEPT', now(), true)`,
              [(await eventOf(`evt_${newId()}`)).id],
            ),
          ),
        ),
      ).toBe('provider_event_facts_ask_operation_echoed_check');
    });

    test('G-COM-005-2 (migration 0149): a dispute keeps its stage and charge, and only a dispute may', async () => {
      const kept = async (dispute: unknown, subject = 'DISPUTE') => {
        const event = await eventOf(`evt_${newId()}`);
        return inTx((tx) =>
          events.recordProviderEventFact(tx, {
            ...held(event.id),
            subject,
            echoedOperationId: null,
            ask: subject === 'DISPUTE' ? { kind: 'NONE' } : { kind: 'HELD' },
            disposition: subject === 'DISPUTE' ? 'KEPT' : 'HELD',
            dispute: dispute as never,
          }),
        );
      };
      for (const dispute of [
        { stage: 'OPENED', disputedReference: `pi_${newId()}` },
        { stage: 'CLOSED_WON', disputedReference: null },
        null,
      ]) {
        const fact = await kept(dispute);
        expect(fact.dispute).toEqual(dispute);
        const again = await inTx((tx) => events.loadProviderEventFact(tx, fact.providerEventId));
        expect(again).toEqual(fact);
      }
      for (const [dispute, subject] of [
        [{ stage: 'WON', disputedReference: null }, 'DISPUTE'],
        [{ stage: 'OPENED', disputedReference: 'a b' }, 'DISPUTE'],
        [undefined, 'DISPUTE'],
        [{ stage: 'OPENED', disputedReference: null }, 'CAPTURE'],
      ] as const) {
        await expect(kept(dispute, subject)).rejects.toThrow(TypeError);
      }
      for (const [stage, reference, constraint] of [
        ['WON', null, 'provider_event_facts_dispute_stage_check'],
        ['OPENED', 'a b', 'provider_event_facts_disputed_reference_check'],
        [null, 'pi_1', 'provider_event_facts_dispute_detail_check'],
      ] as const) {
        expect(
          constraintOf(
            await rejection(
              raw(
                `INSERT INTO commerce.provider_event_facts (provider_event_id, subject, outcome,
                   ask_kind, needs_confirmation, disposition, recorded_at, dispute_stage,
                   disputed_reference)
                 VALUES ($1, 'DISPUTE', 'DECLINED', 'NONE', false, 'KEPT', now(), $2, $3)`,
                [(await eventOf(`evt_${newId()}`)).id, stage, reference],
              ),
            ),
          ),
        ).toBe(constraint);
      }
    });

    test('G-COM-002-20 (migration 0188): a payout report keeps the company whose account sent it, and only a payout may', async () => {
      const payee = await inTx((tx) =>
        payeeReferenceRepository.recordPayeeReference(tx, {
          payeeOrganizationId: newId(),
          provider: PROVIDER,
          providerPayeeReference: `acct_${newId()}`,
          recordedAt: new Date(),
        }),
      );
      const kept = async (payeeProviderReferenceId: string | null, subject = 'PAYOUT_PAID') => {
        const event = await eventOf(`evt_${newId()}`);
        return inTx((tx) =>
          events.recordProviderEventFact(tx, {
            ...held(event.id),
            subject,
            payeeProviderReferenceId,
          }),
        );
      };
      const fact = await kept(payee.id);
      expect(fact.payeeProviderReferenceId).toBe(payee.id);
      expect(await inTx((tx) => events.loadProviderEventFact(tx, fact.providerEventId))).toEqual(
        fact,
      );
      await expect(kept('no uuid')).rejects.toThrow(TypeError);
      await expect(kept(payee.id, 'REFUND')).rejects.toThrow(TypeError);
      expect(
        constraintOf(
          await rejection(
            raw(
              `INSERT INTO commerce.provider_event_facts (provider_event_id, subject, outcome,
                 ask_kind, needs_confirmation, disposition, recorded_at, payee_provider_reference_id)
               VALUES ($1, 'REFUND', 'DECLINED', 'HELD', false, 'HELD', now(), $2)`,
              [(await eventOf(`evt_${newId()}`)).id, payee.id],
            ),
          ),
        ),
      ).toBe('provider_event_facts_payee_payout_check');
    });

    test('G-COM-002-20 (migration 0160): a payout report keeps the request its own data names, and only a payout may', async () => {
      const kept = async (namedRequest: string | null, subject = 'PAYOUT_PAID') => {
        const event = await eventOf(`evt_${newId()}`);
        return inTx((tx) =>
          events.recordProviderEventFact(tx, { ...held(event.id), subject, namedRequest }),
        );
      };
      for (const named of [newId(), 'UNCLEAR', null]) {
        const fact = await kept(named);
        expect(fact.namedRequest).toBe(named);
        const again = await inTx((tx) => events.loadProviderEventFact(tx, fact.providerEventId));
        expect(again).toEqual(fact);
      }
      await expect(kept('unclear')).rejects.toThrow(TypeError);
      await expect(kept(newId(), 'REFUND')).rejects.toThrow(TypeError);
      for (const [subject, named, constraint] of [
        ['PAYOUT_PAID', 'x', 'provider_event_facts_named_request_check'],
        ['REFUND', 'UNCLEAR', 'provider_event_facts_named_request_payout_check'],
      ] as const) {
        expect(
          constraintOf(
            await rejection(
              raw(
                `INSERT INTO commerce.provider_event_facts (provider_event_id, subject, outcome,
                   ask_kind, needs_confirmation, disposition, recorded_at, named_request)
                 VALUES ($1, $2, 'DECLINED', 'HELD', false, 'HELD', now(), $3)`,
                [(await eventOf(`evt_${newId()}`)).id, subject, named],
              ),
            ),
          ),
        ).toBe(constraint);
      }
    });

    describe('the provider sweep records (FIX-COM-004 Part 3, P3-D8; migration 0113)', () => {
      const keptFact = async (): Promise<string> => {
        const event = await inTx((tx) =>
          events.recordProviderEvent(tx, {
            provider: PROVIDER,
            providerEventId: `evt_${newId()}`,
            eventKind: 'DISPUTE_CONFIRMED',
            occurredAt: at,
            receivedAt: later(1),
          }),
        );
        await inTx((tx) =>
          events.recordProviderEventFact(tx, {
            providerEventId: event.id,
            subject: 'DISPUTE',
            outcome: 'CONFIRMED',
            amount: usd(100n),
            echoedOperationId: null,
            namedRequest: null,
            payeeProviderReferenceId: null,
            ask: { kind: 'NONE' },
            dispute: null,
            needsConfirmation: false,
            disposition: 'KEPT',
            reconciliationItemId: null,
            recordedAt: later(2),
          }),
        );
        return event.id;
      };
      const awaiting = (providerEventId: string) => ({
        providerEventId,
        restored: { askKind: 'NONE' as const, operationId: null, needsConfirmation: false },
        settlement: null,
        outcome: 'AWAITING_PERSON' as const,
        reason: 'DISPUTE' as const,
        reconciliationItemId: null,
        sweptAt: later(20),
      });

      test('a sweep record is written once, read with its fact, listed while it awaits a person, append only', async () => {
        const id = await keptFact();
        const before = await inTx((tx) => events.loadSweepFact(tx, id));
        expect(before).toMatchObject({
          event: { id },
          fact: { disposition: 'KEPT' },
          swept: false,
        });
        const listed = await inTx((tx) =>
          events.listSweepFacts(tx, { recordedBefore: later(10), limit: 1000 }),
        );
        expect(listed.map((f) => f.event.id)).toContain(id);
        // a kept fact recorded after the margin's instant is not listed yet
        expect(
          (
            await inTx((tx) => events.listSweepFacts(tx, { recordedBefore: later(1), limit: 1000 }))
          ).map((f) => f.event.id),
        ).not.toContain(id);
        expect(await inTx((tx) => events.recordFactSweep(tx, awaiting(id)))).toEqual(awaiting(id));
        expect(await inTx((tx) => events.loadSweepFact(tx, id, { lock: true }))).toMatchObject({
          swept: true,
        });
        expect(
          (
            await inTx((tx) =>
              events.listSweepFacts(tx, { recordedBefore: later(10), limit: 1000 }),
            )
          ).map((f) => f.event.id),
        ).not.toContain(id);
        expect(
          (
            await inTx((tx) =>
              events.listFactsAwaitingPerson(tx, { limit: 1000, unmatchedBefore: later(0) }),
            )
          ).map((r) => r.providerEventId),
        ).toContain(id);
        expect(await refusal(inTx((tx) => events.recordFactSweep(tx, awaiting(id))))).toEqual({
          code: 'COMMERCE_WRITE_CONFLICT',
          constraint: 'provider_event_fact_sweeps_pkey',
        });
        for (const sql of [
          "UPDATE commerce.provider_event_fact_sweeps SET outcome = 'APPLIED' WHERE provider_event_id = $1",
          'DELETE FROM commerce.provider_event_fact_sweeps WHERE provider_event_id = $1',
        ]) {
          expect(constraintOf(await rejection(raw(sql, [id]))), sql).toBe(
            'provider_event_fact_sweeps_append_only',
          );
        }
      });

      test('G-COM-005-2: failed sweeps of a fact are numbered in order, append only', async () => {
        const id = await keptFact();
        const failed = (errorCode: string, minutes = 20) =>
          inTx((tx) =>
            events.recordSweepFailure(tx, {
              providerEventId: id,
              errorCode,
              failedAt: later(minutes),
              spacingMs: 10 * 60_000,
            }),
          );
        expect(await failed('INTERNAL')).toBe(1);
        // less than the spacing from the last one recorded, on either side: not counted
        expect(await failed('INTERNAL', 29)).toBe(1);
        expect(await failed('INTERNAL', 11)).toBe(1);
        expect(await failed('DATABASE_SERIALIZATION_FAILURE', 30)).toBe(2);
        expect(await failed('INTERNAL', 39)).toBe(2);
        // recorded by a clock that was a year ahead: the count goes on from the right time
        expect(await failed('INTERNAL', 365 * 24 * 60)).toBe(3);
        expect(await failed('INTERNAL', 50)).toBe(4);
        expect(await failed('INTERNAL', 59)).toBe(4);
        expect(await failed('INTERNAL', 60)).toBe(5);
        await expect(failed('not a code')).rejects.toThrow(/errorCode/);
        // two workers whose clocks are 15 minutes apart, failing in turns every 3 minutes
        const other = await keptFact();
        const counts: number[] = [];
        for (const minute of [0, 3, 6, 9, 12]) {
          for (const clock of [0, 15]) {
            counts.push(
              await inTx((tx) =>
                events.recordSweepFailure(tx, {
                  providerEventId: other,
                  errorCode: 'INTERNAL',
                  failedAt: later(minute + clock),
                  spacingMs: 10 * 60_000,
                }),
              ),
            );
          }
        }
        // each clock's first one counts, and later ones only when far from every counted one
        expect(counts).toEqual([1, 2, 2, 2, 2, 2, 2, 2, 2, 3]);
        for (const sql of [
          'UPDATE commerce.provider_event_fact_sweep_failures SET attempt = 9 WHERE provider_event_id = $1',
          'DELETE FROM commerce.provider_event_fact_sweep_failures WHERE provider_event_id = $1',
        ]) {
          expect(constraintOf(await rejection(raw(sql, [id]))), sql).toBe(
            'provider_event_fact_sweep_failures_append_only',
          );
        }
      });

      test('G-COM-002-31: the failures in a row of a check: two at once count one after the other, and a check that works sets them back', async () => {
        const subject = { check: 'PROVIDER_ANSWERS' } as const;
        const fail = (minutes: number, errorCode = 'INTERNAL') =>
          inTx((tx) =>
            checkFailureRepository.countFailure(tx, subject, {
              errorCode,
              failedAt: later(minutes),
              spacingMs: 10 * 60_000,
            }),
          );
        const clear = () => inTx((tx) => checkFailureRepository.clearFailures(tx, subject));
        expect(await clear()).toBe(0);
        // two replicas see the first failure in the same moment
        const first = await Promise.all([fail(0), fail(1)]);
        expect(first.map((f) => f.failures)).toEqual([1, 1]);
        expect(first.filter((f) => f.counted)).toHaveLength(1);
        expect(await fail(9)).toMatchObject({ failures: 1, counted: false });
        expect(await fail(12)).toEqual({ failures: 2, counted: true });
        await expect(fail(30, 'not a code')).rejects.toThrow(/errorCode/);
        expect(await clear()).toBe(2);
        expect(await clear()).toBe(0);
        expect(await fail(13)).toEqual({ failures: 1, counted: true });
        // a clock that ran ahead does not stop the count until the others catch up
        expect(await fail(600)).toEqual({ failures: 2, counted: true });
        expect(await fail(20)).toEqual({ failures: 3, counted: true });
        // the row exists: one replica has read it and has not written yet when a second one looks
        let write: () => void = () => undefined;
        const mayWrite = new Promise<void>((resolve) => {
          write = resolve;
        });
        let read: () => void = () => undefined;
        const hasRead = new Promise<void>((resolve) => {
          read = resolve;
        });
        const one = inTx((tx) =>
          checkFailureRepository.countFailure(
            {
              ...tx,
              query: async (sql: string, params?: readonly unknown[]) => {
                if (sql.includes('UPDATE commerce.check_failures')) {
                  read();
                  await mayWrite;
                }
                return tx.query(sql, params as never);
              },
            } as Transaction,
            subject,
            { errorCode: 'INTERNAL', failedAt: later(40), spacingMs: 10 * 60_000 },
          ),
        );
        await hasRead;
        let done = false;
        const two = fail(41).finally(() => {
          done = true;
        });
        try {
          // it waits for the first one's lock; without the lock it would be done before it
          await vi.waitFor(
            async () => {
              const waits = await raw(
                "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND $1",
                [true],
              );
              expect(waits.rows.length > 0 || done).toBe(true);
            },
            { timeout: 10_000 },
          );
        } finally {
          write();
        }
        expect(await one).toEqual({ failures: 4, counted: true });
        expect(await two).toEqual({ failures: 4, counted: false });
        // a payout names the payout's check only, and no row is deleted
        const insert = (check: string, payoutId: string | null) =>
          rejection(
            raw(
              'INSERT INTO commerce.check_failures (check_name, payout_id, failures) VALUES ($1, $2, 0)',
              [check, payoutId],
            ),
          );
        expect(constraintOf(await insert('PAYOUT_ELIGIBILITY', null))).toBe(
          'check_failures_subject_check',
        );
        expect(constraintOf(await insert('PROVIDER_ANSWERS', null))).toBe(
          'check_failures_subject_key',
        );
        expect(
          constraintOf(
            await rejection(raw('DELETE FROM commerce.check_failures WHERE $1', [true])),
          ),
        ).toBe('check_failures_no_delete');
      });

      test("the shape rules are the schema's: an awaiting code with its outcome only, an item where one is named, a settlement on a joined ask only", async () => {
        const bad = [
          { ...awaiting(''), reason: null },
          { ...awaiting(''), outcome: 'APPLIED' as const },
          { ...awaiting(''), outcome: 'KEPT_WITH_ITEM' as const, reason: null },
          { ...awaiting(''), settlement: 'SETTLED' as const },
          {
            ...awaiting(''),
            restored: { askKind: 'RECORDED' as const, operationId: null, needsConfirmation: false },
          },
        ];
        for (const input of bad) {
          const id = await keptFact();
          expect(
            (
              await refusal(
                inTx((tx) => events.recordFactSweep(tx, { ...input, providerEventId: id })),
              )
            ).code,
            JSON.stringify(input),
          ).toBe('COMMERCE_WRITE_REJECTED');
        }
        const id = await keptFact();
        await expect(
          inTx((tx) => events.recordFactSweep(tx, { ...awaiting(id), outcome: 'LOST' as never })),
        ).rejects.toThrow(TypeError);
        await expect(
          inTx((tx) => events.recordFactSweep(tx, { ...awaiting(id), reason: 'BORED' as never })),
        ).rejects.toThrow(TypeError);
      });
    });

    test("a joined ask keeps its operation id and amount; the shape rules are the schema's", async () => {
      const event = await eventOf(`evt_${newId()}`);
      const operationId = newId();
      const joined = {
        ...held(event.id),
        echoedOperationId: null,
        ask: { kind: 'RECORDED' as const, operationId },
        disposition: 'KEPT' as const,
      };
      expect(await inTx((tx) => events.recordProviderEventFact(tx, joined))).toMatchObject({
        ask: { kind: 'RECORDED', operationId },
        amount: usd(12_550n),
      });
      // a held disposition with a joined ask, and a confirmation with no amount, are refused
      for (const bad of [
        { ...held(''), disposition: 'KEPT' as const },
        { ...held(''), subject: 'DISPUTE' },
      ]) {
        const other = await eventOf(`evt_${newId()}`);
        expect(
          (
            await refusal(
              inTx((tx) =>
                events.recordProviderEventFact(tx, { ...bad, providerEventId: other.id }),
              ),
            )
          ).code,
        ).toBe('COMMERCE_WRITE_REJECTED');
      }
      await expect(
        inTx((tx) =>
          events.recordProviderEventFact(tx, { ...held(event.id), disposition: 'LOST' as never }),
        ),
      ).rejects.toThrow(TypeError);
      // ADR-0019 PC-7: a confirmation without the provider's amount is refused before any write
      await expect(
        inTx((tx) => events.recordProviderEventFact(tx, { ...held(event.id), amount: null })),
      ).rejects.toThrow(TypeError);
      // the amount is its own append-only row
      expect(
        constraintOf(
          await rejection(
            raw(
              'UPDATE commerce.provider_event_fact_amounts SET amount_minor = 1 WHERE provider_event_id = $1',
              [event.id],
            ),
          ),
        ),
      ).toBe('provider_event_fact_amounts_append_only');
    });
  });

  describe('the examinations of unknown calls (FIX-COM-004 Part 3, P3-D6, review M-1; migration 0113)', () => {
    /** A capture intent of a fresh payment (the attempts' foreign key). */
    const intentOf = async (): Promise<string> => {
      const payment = await inTx((tx) => createPayment(tx));
      const operationId = newId();
      await inTx((tx) =>
        intentRepository.recordIntent(tx, {
          operationId,
          paymentId: payment.id,
          command: 'CapturePayment',
          amount: usd(12_550n),
          paymentAuthorizationId: newId(),
          feePolicy: {
            policyName: 'commerce.platform-fee',
            policyVersion: 1,
            rate: basisPoints(1_000),
          },
          askedByUserId: newId(),
          askedAt: at,
        }),
      );
      return operationId;
    };
    const claim = (operationId: string, attemptedAt: Date, lastBefore: Date, maxAttempts = 3) =>
      inTx((tx) =>
        intentRepository.claimReadAttempt(tx, {
          operationId,
          maxAttempts,
          lastBefore,
          attemptedAt,
        }),
      );
    const finish = (operationId: string, attempt: number, outcome: 'UNRESOLVED' | 'RESOLVED') =>
      inTx((tx) =>
        intentRepository.recordReadOutcome(tx, {
          operationId,
          attempt,
          outcome,
          recordedAt: later(9),
        }),
      );

    test('claimed before the read, numbered from one, limited and spaced; a claim counts whatever follows', async () => {
      const operationId = await intentOf();
      expect(await claim(operationId, later(5), later(100))).toEqual({ attempt: 1 });
      // the spacing: the last claim is not before lastBefore
      expect(await claim(operationId, later(6), later(5))).toBeUndefined();
      // a claim with no outcome (a crash after the read) still counts
      expect(await claim(operationId, later(7), later(100))).toEqual({ attempt: 2 });
      await finish(operationId, 2, 'UNRESOLVED');
      expect(await claim(operationId, later(8), later(100))).toEqual({ attempt: 3 });
      // the limit
      expect(await claim(operationId, later(9), later(100))).toBeUndefined();
      // another operation starts at one; a concluding outcome ends the examinations
      const other = await intentOf();
      expect(await claim(other, later(5), later(100))).toEqual({ attempt: 1 });
      await finish(other, 1, 'RESOLVED');
      expect(await claim(other, later(6), later(100))).toBeUndefined();
      expect(
        (
          await raw(
            'SELECT attempt, phase, outcome FROM commerce.provider_call_read_attempts WHERE operation_id = $1 ORDER BY attempt, phase DESC',
            [other],
          )
        ).rows,
      ).toEqual([
        { attempt: 1, phase: 'STARTED', outcome: null },
        { attempt: 1, phase: 'FINISHED', outcome: 'RESOLVED' },
      ]);
    });

    test('an outcome only for a claimed attempt and once; the schema keeps the shape, the intent key and append only', async () => {
      const operationId = await intentOf();
      await expect(finish(operationId, 1, 'UNRESOLVED')).rejects.toThrow(
        /the inserted row cannot be read/,
      );
      await claim(operationId, later(5), later(100));
      await finish(operationId, 1, 'UNRESOLVED');
      expect(await refusal(finish(operationId, 1, 'RESOLVED'))).toEqual({
        code: 'COMMERCE_WRITE_CONFLICT',
        constraint: 'provider_call_read_attempts_pkey',
      });
      await expect(
        inTx((tx) =>
          intentRepository.recordReadOutcome(tx, {
            operationId,
            attempt: 1,
            outcome: 'SENT' as never,
            recordedAt: later(5),
          }),
        ),
      ).rejects.toThrow(TypeError);
      expect(
        constraintOf(
          await rejection(
            raw(
              "INSERT INTO commerce.provider_call_read_attempts (operation_id, attempt, phase, outcome, attempted_at) VALUES ($1, 9, 'STARTED', 'RESOLVED', now())",
              [operationId],
            ),
          ),
        ),
      ).toBe('provider_call_read_attempts_outcome_shape_check');
      expect(
        constraintOf(
          await rejection(
            raw(
              "INSERT INTO commerce.provider_call_read_attempts (operation_id, attempt, phase, outcome, attempted_at) VALUES ($1, 1, 'STARTED', NULL, now())",
              [newId()],
            ),
          ),
        ),
      ).toBe('provider_call_read_attempts_operation_id_fkey');
      for (const sql of [
        "UPDATE commerce.provider_call_read_attempts SET outcome = 'RESOLVED' WHERE operation_id = $1",
        'DELETE FROM commerce.provider_call_read_attempts WHERE operation_id = $1',
      ]) {
        expect(constraintOf(await rejection(raw(sql, [operationId]))), sql).toBe(
          'provider_call_read_attempts_append_only',
        );
      }
      expect(
        constraintOf(await rejection(raw('TRUNCATE commerce.provider_call_read_attempts'))),
      ).toBe('provider_call_read_attempts_append_only');
    });
  });

  describe('provider events (D-13)', () => {
    test('recorded once per (provider, provider event id), normalised fields only, append only', async () => {
      const payment = await inTx((tx) => createPayment(tx));
      const event = await inTx((tx) =>
        events.recordProviderEvent(tx, {
          provider: PROVIDER,
          providerEventId: 'evt_1',
          eventKind: 'PAYMENT_CAPTURED',
          providerObjectReference: 'ch_1',
          paymentId: payment.id,
          occurredAt: at,
          receivedAt: later(1),
        }),
      );
      expect(await inTx((tx) => events.loadProviderEvent(tx, PROVIDER, 'evt_1'))).toEqual(event);
      expect(
        await refusal(
          inTx((tx) =>
            events.recordProviderEvent(tx, {
              provider: PROVIDER,
              providerEventId: 'evt_1',
              eventKind: 'PAYMENT_CAPTURED',
              occurredAt: at,
              receivedAt: later(2),
            }),
          ),
        ),
      ).toEqual({
        code: 'COMMERCE_WRITE_CONFLICT',
        constraint: 'provider_events_provider_event_key',
      });
      // the same id from another provider is another event
      await inTx((tx) =>
        events.recordProviderEvent(tx, {
          provider: 'other-provider',
          providerEventId: 'evt_1',
          eventKind: 'PAYMENT_CAPTURED',
          occurredAt: at,
          receivedAt: at,
        }),
      );
      for (const sql of [
        "UPDATE commerce.provider_events SET event_kind = 'X' WHERE id = $1",
        'DELETE FROM commerce.provider_events WHERE id = $1',
      ]) {
        expect(constraintOf(await rejection(raw(sql, [event.id]))), sql).toBe(
          'provider_events_append_only',
        );
      }
    });

    test('a vendor-shaped provider key, a reference with a space or an unknown payment is refused', async () => {
      const base = {
        provider: PROVIDER,
        providerEventId: newId(),
        eventKind: 'PAYOUT_PAID',
        occurredAt: at,
        receivedAt: at,
      };
      for (const bad of [
        { provider: 'Some Vendor' },
        { providerEventId: 'has space' },
        { eventKind: 'paid' },
      ]) {
        await expect(
          inTx((tx) => events.recordProviderEvent(tx, { ...base, ...bad })),
        ).rejects.toThrow(TypeError);
      }
      expect(
        await refusal(
          inTx((tx) => events.recordProviderEvent(tx, { ...base, paymentId: newId() })),
        ),
      ).toMatchObject({
        code: 'COMMERCE_WRITE_REJECTED',
        constraint: 'provider_events_payment_id_fkey',
      });
    });
  });

  describe('reconciliation items (OD-W6-25 option A)', () => {
    test('opened with a signed difference, resolved once by a person by compare-and-set, never deleted', async () => {
      const payment = await inTx((tx) => createPayment(tx));
      const item = await inTx((tx) =>
        items.createReconciliationItem(tx, {
          kind: 'AMOUNT_MISMATCH',
          paymentId: payment.id,
          difference: usd(-125n),
          detectedAt: at,
        }),
      );
      expect(item).toMatchObject({ status: 'OPEN', version: 1, difference: usd(-125n) });
      const staff = newId();
      const resolved = await inTx((tx) =>
        items.resolveReconciliationItem(tx, {
          id: item.id,
          version: 1,
          resolvedByUserId: staff,
          resolvedAt: later(5),
        }),
      );
      expect(resolved).toMatchObject({ status: 'RESOLVED', version: 2, resolvedByUserId: staff });
      // G-COM-005-39: nobody writes its number, so a closing by the version before the counter has one too
      expect(resolved.closedOrder).toBeGreaterThan(item.openedOrder);
      expect(item.openedOrder).toBeGreaterThan(0);
      expect(
        (
          await appRejection(
            inTx((tx) =>
              items.resolveReconciliationItem(tx, {
                id: item.id,
                version: 1,
                resolvedByUserId: staff,
                resolvedAt: later(6),
              }),
            ),
          )
        ).code,
      ).toBe('VERSION_CONFLICT');
      expect(
        await refusal(
          inTx((tx) =>
            items.resolveReconciliationItem(tx, {
              id: item.id,
              version: 2,
              resolvedByUserId: staff,
              resolvedAt: later(6),
            }),
          ),
        ),
      ).toEqual({
        code: 'COMMERCE_WRITE_CONFLICT',
        constraint: 'reconciliation_items_resolved_fixed',
      });
      expect(
        constraintOf(
          await rejection(
            raw('UPDATE commerce.reconciliation_items SET difference_minor = 0 WHERE id = $1', [
              item.id,
            ]),
          ),
        ),
      ).toBe('reconciliation_items_identity_fixed');
      expect(
        constraintOf(
          await rejection(
            raw('DELETE FROM commerce.reconciliation_items WHERE id = $1', [item.id]),
          ),
        ),
      ).toBe('reconciliation_items_no_delete');
      expect(
        (
          await appRejection(
            inTx((tx) =>
              items.resolveReconciliationItem(tx, {
                id: newId(),
                version: 1,
                resolvedByUserId: staff,
                resolvedAt: at,
              }),
            ),
          )
        ).code,
      ).toBe('COMMERCE_RECONCILIATION_ITEM_NOT_FOUND');
    });

    test('a status-only mismatch has a zero difference; a resolution at no real time or without a person is refused, and one with an earlier time than the detection is kept', async () => {
      const item = await inTx((tx) =>
        items.createReconciliationItem(tx, {
          kind: 'STATE_MISMATCH',
          difference: usd(0n),
          detectedAt: at,
        }),
      );
      expect(item.difference).toEqual(usd(0n));
      expect(
        await refusal(
          raw(
            `UPDATE commerce.reconciliation_items SET status = 'RESOLVED', resolved_at = '-infinity',
               resolved_by_user_id = $2 WHERE id = $1`,
            [item.id, newId()],
          ),
        ),
      ).toMatchObject({ constraint: 'reconciliation_items_resolution_check' });
      expect(
        await refusal(
          raw(
            `UPDATE commerce.reconciliation_items SET status = 'RESOLVED', resolved_at = $2 WHERE id = $1`,
            [item.id, later(1)],
          ),
        ),
      ).toMatchObject({ constraint: 'reconciliation_items_resolution_check' });
      // after a clock was set back; the numbers say what came first (G-COM-005-49)
      const closed = await inTx((tx) =>
        items.resolveReconciliationItem(tx, {
          id: item.id,
          version: item.version,
          resolvedByUserId: newId(),
          resolvedAt: later(-1),
        }),
      );
      expect(closed.resolvedAt).toEqual(later(-1));
      expect(closed.closedOrder).toBeGreaterThan(closed.openedOrder);
    });

    test('M-5: an item names its payment in the payment currency', async () => {
      expect(
        await refusal(
          inTx((tx) =>
            items.createReconciliationItem(tx, {
              kind: 'ORPHAN',
              paymentId: newId(),
              difference: usd(1n),
              detectedAt: at,
            }),
          ),
        ),
      ).toMatchObject({ constraint: 'reconciliation_items_payment_fkey' });
    });
  });

  describe('customer payment profile references (OD-W6-18 option A; D-15; G-COM-002-1)', () => {
    test('one per payer, provider and payee (ADR-0021 SC-2 A), unique provider customer id, append only', async () => {
      const payer = newId();
      const payee = newId();
      const reference = await inTx((tx) =>
        profiles.recordProfileReference(tx, {
          payerUserId: payer,
          provider: PROVIDER,
          payeeOrganizationId: payee,
          providerCustomerReference: 'acct_1/cus_1',
        }),
      );
      expect(reference.payeeOrganizationId).toBe(payee);
      expect(await inTx((tx) => profiles.loadProfileReference(tx, payer, PROVIDER, payee))).toEqual(
        reference,
      );
      // another payee's account holds another customer of the same payer
      expect(
        await inTx((tx) => profiles.loadProfileReference(tx, payer, PROVIDER, newId())),
      ).toBeUndefined();
      const other = newId();
      await inTx((tx) =>
        profiles.recordProfileReference(tx, {
          payerUserId: payer,
          provider: PROVIDER,
          payeeOrganizationId: other,
          providerCustomerReference: 'acct_2/cus_1',
        }),
      );
      expect(
        await refusal(
          inTx((tx) =>
            profiles.recordProfileReference(tx, {
              payerUserId: payer,
              provider: PROVIDER,
              payeeOrganizationId: payee,
              providerCustomerReference: 'acct_1/cus_2',
            }),
          ),
        ),
      ).toEqual({
        code: 'COMMERCE_WRITE_CONFLICT',
        constraint: 'customer_payment_profile_references_payer_payee_key',
      });
      expect(
        await refusal(
          inTx((tx) =>
            profiles.recordProfileReference(tx, {
              payerUserId: newId(),
              provider: PROVIDER,
              payeeOrganizationId: payee,
              providerCustomerReference: 'acct_1/cus_1',
            }),
          ),
        ),
      ).toEqual({
        code: 'COMMERCE_WRITE_CONFLICT',
        constraint: 'customer_payment_profile_references_reference_key',
      });
      expect(
        constraintOf(
          await rejection(
            raw('DELETE FROM commerce.customer_payment_profile_references WHERE id = $1', [
              reference.id,
            ]),
          ),
        ),
      ).toBe('customer_payment_profile_references_append_only');
    });
  });

  describe('operation keys (D-16)', () => {
    test('recorded once per aggregate and operation id; the earlier command is returned; a key may be removed (expiry)', async () => {
      const aggregate = { type: 'Payment', id: newId() } as const;
      const operationId = newId();
      expect(
        await inTx((tx) =>
          operationRepository.recordOperation(tx, aggregate, operationId, 'CapturePayment'),
        ),
      ).toEqual({
        recorded: true,
      });
      expect(
        await inTx((tx) =>
          operationRepository.recordOperation(tx, aggregate, operationId, 'RefundPayment'),
        ),
      ).toEqual({
        recorded: false,
      });
      expect(await inTx((tx) => operationRepository.commandOf(tx, aggregate, operationId))).toBe(
        'CapturePayment',
      );
      await expect(
        inTx((tx) =>
          operationRepository.recordOperation(
            tx,
            { type: 'Refund' as never, id: newId() },
            newId(),
            'X',
          ),
        ),
      ).rejects.toThrow(TypeError);
      // no delete guard by design: FIX-COM-004's expiry removes keys 30 days old (owner decision 2026-12-24)
      await db().transaction((tx) =>
        tx.query('DELETE FROM commerce.aggregate_operations WHERE aggregate_id = $1', [
          aggregate.id,
        ]),
      );
      expect(
        await inTx((tx) => operationRepository.commandOf(tx, aggregate, operationId)),
      ).toBeUndefined();
    });
  });
});
