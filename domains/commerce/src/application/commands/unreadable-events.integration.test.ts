import { randomUUID } from 'node:crypto';

import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import { createScriptedPaymentProvider } from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type {
  CommerceApplication,
  CommerceOutbox,
  CommerceOutboxEventInput,
} from '../../contracts/application.js';
import type { UnreadableEvent } from '../../domain/aggregates/model.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import { unreadableEventRepository } from '../../infrastructure/repositories/unreadable-event-repository.js';
import { type World, STAFF, composeFor, newWorld } from './application.test-support.js';
import {
  UNREADABLE_EVENTS_PER_ITEM,
  UNREADABLE_EVENTS_PER_TYPE,
  UNREADABLE_EVENT_KIND,
} from './unreadable-events.js';

/**
 * G-COM-006-3 on a real PostgreSQL: a provider event nobody can read reaches a person once, by its labels,
 * moves nothing, and many of them fill neither the queue nor the table. Test references only.
 */
describe('G-COM-006-3: a provider event Fixora cannot read', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let app: CommerceApplication;
  let appended: CommerceOutboxEventInput[];
  /** Each test has a provider of its own, so no item of another test is open for it. */
  let provider: string;
  const outbox: CommerceOutbox = {
    async append(tx, input) {
      await tx.query('SELECT 1');
      appended.push(input);
      return input;
    },
  };
  beforeEach(() => {
    world = newWorld();
    appended = [];
    app = composeFor(db(), world, createScriptedPaymentProvider().providers, { outbox });
    provider = `p${randomUUID().slice(0, 8)}`;
  });

  const event = (over: Partial<UnreadableEvent> = {}): UnreadableEvent => ({
    provider,
    eventId: `evt_${randomUUID()}`,
    eventType: 'refund.updated',
    accountReference: 'acct_test1',
    ...over,
  });
  const report = (one: UnreadableEvent) =>
    inTx((tx) => app.providerWebhooks.recorder.recordUnreadable(tx, one));
  const items = async () =>
    inTx(
      async (tx) =>
        (
          await tx.query<{
            id: string;
            kind: string;
            status: string;
            version: number;
            events: number;
          }>(
            `SELECT i.id, i.kind, i.status, i.version, count(*)::int AS events
               FROM commerce.reconciliation_items i
               JOIN commerce.unreadable_provider_events u ON u.reconciliation_item_id = i.id
              WHERE u.provider = $1 GROUP BY i.id ORDER BY i.detected_at, i.created_at, i.id`,
            [provider],
          )
        ).rows,
    );
  const close = (id: string, version: number) =>
    inTx((tx) =>
      app.commands.resolveUnmatchedReconciliationItem(tx, {
        actor: { type: 'user', userId: STAFF },
        reconciliationItemId: id,
        reason: 'Looked at the provider; nothing is missing.',
        expectedVersion: version,
      }),
    );
  /** Everything else Commerce holds, counted: none of it may change. */
  const everythingElse = () =>
    inTx(async (tx) => {
      const { rows } = await tx.query<{ name: string }>(
        `SELECT relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'commerce' AND c.relkind = 'r'
            AND relname NOT IN ('unreadable_provider_events', 'reconciliation_items') ORDER BY 1`,
      );
      const counts: Record<string, string> = {};
      for (const { name } of rows) {
        const found = await tx.query<{ n: string }>(`SELECT count(*) AS n FROM commerce.${name}`);
        counts[name] = found.rows[0]?.n ?? '';
      }
      return counts;
    });

  test('a person is told once, with the id, the type and the account; nothing else changes', async () => {
    const before = await everythingElse();
    const one = event({ eventType: 'charge.dispute.created' });
    expect(await report(one)).toBe('TOLD');
    expect(await report(one)).toBe('KNOWN');
    expect(await everythingElse()).toEqual(before);
    const [item, ...more] = await items();
    expect(more).toEqual([]);
    expect(item).toMatchObject({ kind: UNREADABLE_EVENT_KIND, status: 'OPEN', events: 1 });
    expect(appended).toHaveLength(1);
    expect(appended[0]).toMatchObject({
      payload: {
        reconciliation_item_id: item?.id,
        payment_id: null,
        kind: UNREADABLE_EVENT_KIND,
        difference: { amount_minor: 0, currency: 'USD' },
      },
    });
    expect(JSON.stringify(appended)).not.toContain(one.eventId);
    const shown = await inTx((tx) =>
      unreadableEventRepository.listUnreadableEvents(tx, [item?.id ?? '']),
    );
    expect(shown).toEqual([
      {
        reconciliationItemId: item?.id,
        eventId: one.eventId,
        eventType: 'charge.dispute.created',
        accountReference: 'acct_test1',
      },
    ]);
  });

  test('the staff list names the events of the item, and of no other item', async () => {
    const one = event();
    await report(one);
    await report(event());
    const listed = (await app.queries.listReconciliationItems('OPEN')).items;
    const id = (await items())[0]?.id;
    const mine = listed.find((item) => item.id === id);
    // the list holds the 50 oldest open items of this database
    if (mine !== undefined) {
      expect(mine).toMatchObject({ payment_id: null, payout_id: null, version: 2 });
      expect(mine.unreadable_events).toHaveLength(2);
      expect(mine.unreadable_events[0]).toEqual({
        event_id: one.eventId,
        event_type: 'refund.updated',
        provider_account: 'acct_test1',
      });
    }
    expect(mine).toBeDefined();
    for (const item of listed.filter((other) => other.kind !== UNREADABLE_EVENT_KIND)) {
      expect(item.unreadable_events).toEqual([]);
    }
  });

  test('later events join the open item, so there is one item and one announcement', async () => {
    expect(await report(event())).toBe('TOLD');
    expect(await report(event())).toBe('ADDED');
    expect(await report(event({ eventType: 'transfer.reversed' }))).toBe('ADDED');
    expect((await items()).map((i) => [i.status, i.events])).toEqual([['OPEN', 3]]);
    expect(appended).toHaveLength(1);
  });

  test('a flood of one type is not listed beyond its bound, and does not hide another type', async () => {
    for (let n = 0; n < UNREADABLE_EVENTS_PER_TYPE; n += 1) await report(event());
    for (let n = 0; n < 5; n += 1) expect(await report(event())).toBe('NOT_LISTED');
    expect(await report(event({ eventType: 'charge.dispute.created' }))).toBe('ADDED');
    expect((await items()).map((i) => i.events)).toEqual([UNREADABLE_EVENTS_PER_TYPE + 1]);
  });

  test('a flood of many types ends at the bound of the item', async () => {
    const answers: string[] = [];
    for (let n = 0; n < UNREADABLE_EVENTS_PER_ITEM + 3; n += 1) {
      answers.push(await report(event({ eventType: `type_${String(n)}` })));
    }
    expect(answers.slice(-4)).toEqual(['ADDED', 'NOT_LISTED', 'NOT_LISTED', 'NOT_LISTED']);
    expect((await items()).map((i) => i.events)).toEqual([UNREADABLE_EVENTS_PER_ITEM]);
    expect(appended).toHaveLength(1);
  });

  test('many at once open one item and stay inside the bound', async () => {
    const answers = await Promise.all(Array.from({ length: 25 }, () => report(event())));
    expect(answers.filter((a) => a === 'TOLD')).toHaveLength(1);
    expect(answers.filter((a) => a === 'ADDED')).toHaveLength(UNREADABLE_EVENTS_PER_TYPE - 1);
    expect((await items()).map((i) => i.events)).toEqual([UNREADABLE_EVENTS_PER_TYPE]);
    const same = event({ eventType: 'transfer.reversed' });
    const twice = await Promise.all([report(same), report(same), report(same)]);
    expect([...twice].sort()).toEqual(['ADDED', 'KNOWN', 'KNOWN']);
  });

  test('staff close it with a reason; an old event stays known and a new one opens a new item', async () => {
    const one = event();
    await report(one);
    const [item] = await items();
    const closed = await close(item?.id ?? '', item?.version ?? 0);
    expect(closed.data.reconciliation_item).toMatchObject({
      status: 'RESOLVED',
      resolved_by_user_id: STAFF,
    });
    expect(await report(one)).toBe('KNOWN');
    expect(await report(event())).toBe('TOLD');
    expect((await items()).map((i) => i.status).sort()).toEqual(['OPEN', 'RESOLVED']);
  });

  test('nobody closes it on a list that lacks a later event', async () => {
    await report(event());
    const [read] = await items();
    await report(event());
    const refused = await appRejection(close(read?.id ?? '', read?.version ?? 0));
    expect(refused.details).toMatchObject({ current_version: 2 });
    expect((await items()).map((i) => i.status)).toEqual(['OPEN']);
  });

  test('an item that is closed while an event arrives takes no more: the event opens another', async () => {
    await report(event());
    const [item] = await items();
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let closing = (): void => undefined;
    const isClosing = new Promise<void>((resolve) => {
      closing = resolve;
    });
    const closed = inTx(async (tx) => {
      await app.commands.resolveUnmatchedReconciliationItem(tx, {
        actor: { type: 'user', userId: STAFF },
        reconciliationItemId: item?.id ?? '',
        reason: 'Looked at the provider; nothing is missing.',
        expectedVersion: item?.version ?? 0,
      });
      closing();
      await held;
    });
    await isClosing;
    // it reads the item as open and then waits for its row
    const arriving = report(event());
    await new Promise((resolve) => setTimeout(resolve, 200));
    release();
    await closed;
    expect(await arriving).toBe('TOLD');
    expect((await items()).map((i) => [i.status, i.events])).toEqual([
      ['RESOLVED', 1],
      ['OPEN', 1],
    ]);
  });

  test('an event outside the stored shape is refused, not cut to fit', async () => {
    for (const bad of [
      { eventId: 'evt<1>' },
      { eventType: 'Not A Type' },
      { accountReference: '' },
    ]) {
      await expect(report(event(bad))).rejects.toThrow();
    }
    expect(await items()).toEqual([]);
  });
});
