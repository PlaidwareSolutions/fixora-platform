import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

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
import { operationRepository } from './operation-repository.js';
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
      ask: { kind: 'HELD' as const },
      needsConfirmation: false,
      disposition: 'HELD' as const,
      reconciliationItemId: null,
      recordedAt: later(2),
    });

    test('written once with its event, read back unchanged, append only', async () => {
      const event = await eventOf(`evt_${newId()}`);
      const fact = await inTx((tx) => events.recordProviderEventFact(tx, held(event.id)));
      expect(fact).toEqual({ ...held(event.id), echoedOperationId: fact.echoedOperationId });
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
      expect(
        constraintOf(
          await rejection(
            raw('TRUNCATE commerce.provider_event_fact_amounts, commerce.provider_event_facts'),
          ),
        ),
      ).toMatch(/^provider_event_fact(s|_amounts)_append_only$/);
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

    test('a status-only mismatch has a zero difference; a resolution before detection or without a person is refused', async () => {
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
            `UPDATE commerce.reconciliation_items SET status = 'RESOLVED', resolved_at = $2,
               resolved_by_user_id = $3 WHERE id = $1`,
            [item.id, later(-1), newId()],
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

  describe('customer payment profile references (OD-W6-18 option A; D-15)', () => {
    test('one per payer and provider, unique provider customer id, append only', async () => {
      const payer = newId();
      const reference = await inTx((tx) =>
        profiles.recordProfileReference(tx, {
          payerUserId: payer,
          provider: PROVIDER,
          providerCustomerReference: 'cus_1',
        }),
      );
      expect(await inTx((tx) => profiles.loadProfileReference(tx, payer, PROVIDER))).toEqual(
        reference,
      );
      expect(
        await refusal(
          inTx((tx) =>
            profiles.recordProfileReference(tx, {
              payerUserId: payer,
              provider: PROVIDER,
              providerCustomerReference: 'cus_2',
            }),
          ),
        ),
      ).toEqual({
        code: 'COMMERCE_WRITE_CONFLICT',
        constraint: 'customer_payment_profile_references_payer_key',
      });
      expect(
        await refusal(
          inTx((tx) =>
            profiles.recordProfileReference(tx, {
              payerUserId: newId(),
              provider: PROVIDER,
              providerCustomerReference: 'cus_1',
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
      // no delete guard by design: FIX-COM-004's expiry removes keys 30 days old (FD-14 statement 8)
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
