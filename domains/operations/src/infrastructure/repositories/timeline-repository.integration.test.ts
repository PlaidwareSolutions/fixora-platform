import * as testing from '@fixora/platform-database/testing';
import type { EventEnvelope } from '@fixora/event-types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createTimelineConsumers } from '../../application/commands/timeline-projection.js';
import type { OperationsRuntime } from '../../application/commands/runtime.js';
import { getUnifiedTimeline } from '../../application/queries/queries.js';
import type { TimelineEntryInput } from '../../domain/aggregates/model.js';
import { opsCaseRepository } from './ops-case-repository.js';
import {
  appRejection,
  at,
  createCase,
  later,
  newId,
  refusal,
  useTestDatabase,
} from './operations.test-support.js';
import { timelineRepository as repo } from './timeline-repository.js';

/**
 * FIX-OPS-004 Part A2, plan D-15 to D-17, against a real PostgreSQL: an entry is written once per
 * event and subject however often it is delivered; a subject's entries come oldest first, paged by
 * the entry id, and never another subject's; the table is append only; `GetUnifiedTimeline` reads
 * the case's subject.
 */

const entry = (fields: Partial<TimelineEntryInput> = {}): TimelineEntryInput => ({
  eventId: newId(),
  eventType: 'fixora.marketplace_fulfillment.matching_started',
  eventVersion: 1,
  producer: 'marketplace-fulfillment',
  subjectType: 'SERVICE_REQUEST',
  subjectId: newId(),
  occurredAt: at,
  ...fields,
});

const runtime = { cases: opsCaseRepository } as unknown as OperationsRuntime;

describe('FIX-OPS-004 Part A2: the timeline projection', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });

  test('an entry is written once per event and subject; a second write adds nothing', async () => {
    const first = entry();
    expect(await inTx((tx) => repo.recordEntries(tx, [first]))).toBe(1);
    expect(await inTx((tx) => repo.recordEntries(tx, [first]))).toBe(0);
    // the same event naming another subject is its own entry
    expect(
      await inTx((tx) =>
        repo.recordEntries(tx, [{ ...first, subjectType: 'TECHNICIAN', subjectId: newId() }]),
      ),
    ).toBe(1);
    const page = await inTx((tx) =>
      repo.listForSubject(tx, first.subjectType, first.subjectId, { limit: 50 }),
    );
    expect(page.entries.map((e) => e.eventId)).toEqual([first.eventId]);
  });

  test("a subject's entries come oldest first, paged by the entry id, and never another subject's", async () => {
    const subjectId = newId();
    const minutes = [5, 1, 3, 2, 4];
    const written = minutes.map((m) => entry({ subjectId, occurredAt: later(m) }));
    await inTx((tx) =>
      repo.recordEntries(tx, [...written, entry(), entry({ subjectId: newId() })]),
    );
    // another subject type with the same id is another subject
    await inTx((tx) => repo.recordEntries(tx, [entry({ subjectType: 'WORK_ORDER', subjectId })]));
    const first = await inTx((tx) =>
      repo.listForSubject(tx, 'SERVICE_REQUEST', subjectId, { limit: 2 }),
    );
    expect(first.entries.map((e) => e.occurredAt.getTime())).toEqual(
      [later(1), later(2)].map(Number),
    );
    expect(first.nextAfter).toBe(first.entries[1]?.id);
    const second = await inTx((tx) =>
      repo.listForSubject(tx, 'SERVICE_REQUEST', subjectId, {
        after: first.nextAfter ?? '',
        limit: 2,
      }),
    );
    expect(second.entries.map((e) => e.occurredAt.getTime())).toEqual(
      [later(3), later(4)].map(Number),
    );
    const last = await inTx((tx) =>
      repo.listForSubject(tx, 'SERVICE_REQUEST', subjectId, {
        after: second.nextAfter ?? '',
        limit: 2,
      }),
    );
    expect(last.entries.map((e) => e.occurredAt.getTime())).toEqual([later(5).getTime()]);
    expect(last.nextAfter).toBeNull();
    // a cursor that names another subject's entry yields an empty page
    const foreign = entry();
    await inTx((tx) => repo.recordEntries(tx, [foreign]));
    const foreignId = (
      await inTx((tx) =>
        repo.listForSubject(tx, 'SERVICE_REQUEST', foreign.subjectId, { limit: 1 }),
      )
    ).entries[0]?.id;
    const empty = await inTx((tx) =>
      repo.listForSubject(tx, 'SERVICE_REQUEST', subjectId, { after: foreignId ?? '', limit: 50 }),
    );
    expect(empty.entries).toEqual([]);
  });

  test('the table is append only: no update, no delete', async () => {
    const written = entry();
    await inTx((tx) => repo.recordEntries(tx, [written]));
    await expect(
      refusal(
        inTx((tx) =>
          tx.query('UPDATE operations.timeline_entries SET producer = $1 WHERE event_id = $2', [
            'other',
            written.eventId,
          ]),
        ),
      ),
    ).resolves.toBeDefined();
    await expect(
      refusal(
        inTx((tx) =>
          tx.query('DELETE FROM operations.timeline_entries WHERE event_id = $1', [
            written.eventId,
          ]),
        ),
      ),
    ).resolves.toBeDefined();
  });

  test('a consumer delivered the same event twice writes its entries once', async () => {
    const consumers = createTimelineConsumers({ timeline: repo });
    const consumer = consumers.find((c) => c.eventType === 'fixora.service_execution.work_started');
    if (consumer === undefined) throw new Error('consumer');
    const requestId = newId();
    const event = {
      event_id: newId(),
      event_type: consumer.eventType,
      event_version: 1,
      occurred_at: later(7).toISOString(),
      payload: { service_request_id: requestId, work_order_id: newId(), technician_id: newId() },
    } as unknown as EventEnvelope;
    await inTx((tx) => consumer.handle(tx, event));
    await inTx((tx) => consumer.handle(tx, event));
    const { rows } = await inTx((tx) =>
      tx.query<{ n: string }>(
        'SELECT count(*)::text AS n FROM operations.timeline_entries WHERE event_id = $1',
        [event.event_id],
      ),
    );
    expect(rows[0]?.n).toBe('3');
  });

  test("GetUnifiedTimeline reads the case's subject and answers identifiers, types and times only", async () => {
    const opened = await inTx((tx) => createCase(tx));
    await inTx((tx) =>
      repo.recordEntries(tx, [
        entry({ subjectId: opened.subjectId, occurredAt: later(2) }),
        entry({ subjectId: opened.subjectId, occurredAt: later(1) }),
        entry(),
      ]),
    );
    const page = await inTx((tx) => getUnifiedTimeline(runtime, repo, tx, opened.id));
    expect(page.case_id).toBe(opened.id);
    expect(page.subject_type).toBe('SERVICE_REQUEST');
    expect(page.subject_id).toBe(opened.subjectId);
    expect(page.entries.map((e) => e.occurred_at)).toEqual(
      [later(1), later(2)].map((d) => d.toISOString()),
    );
    expect(Object.keys(page.entries[0] ?? {}).sort()).toEqual(
      [
        'entry_id',
        'event_id',
        'event_type',
        'event_version',
        'occurred_at',
        'producer',
        'subject_id',
        'subject_type',
      ].sort(),
    );
    expect(page.next_after).toBeNull();
    const unknown = await appRejection(
      inTx((tx) => getUnifiedTimeline(runtime, repo, tx, newId())),
    );
    expect(unknown.code).toBe('OPERATIONS_CASE_NOT_FOUND');
    for (const options of [{ limit: 0 }, { limit: 51 }, { after: 'x' }]) {
      const invalid = await appRejection(
        inTx((tx) => getUnifiedTimeline(runtime, repo, tx, opened.id, options)),
      );
      expect(invalid.code).toBe('OPERATIONS_REQUEST_INVALID');
    }
  });
});
