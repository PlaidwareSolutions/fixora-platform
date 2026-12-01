import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { EventProjection, NewAnalyticsFact } from '../../domain/aggregates/model.js';
import {
  appRejection,
  at,
  deferred,
  later,
  newCode,
  newId,
  projectionIn,
  refusal,
  useTestDatabase,
} from './intelligence.test-support.js';
import { projectionRepository as projections } from './projection-repository.js';
import { testChange } from '../../domain/state-machines/minted.test-support.js';

/**
 * AC-2 of FIX-INT-001: the EventProjection aggregate and its analytics facts against a real
 * PostgreSQL (decisions D-1, D-5, D-6; invariants 2 and 6): the projection saved by
 * compare-and-set, the watermark moving forward only and cleared on entering REBUILDING, facts
 * recorded once per source event, never changed, and deleted only while the projection is
 * REBUILDING, including when a delete races a move out of REBUILDING.
 */
describe('FIX-INT-001: the projection repository', () => {
  const { db, inTx } = useTestDatabase(testing, { beforeAll, afterAll });

  const factOf = (projection: EventProjection, overrides: Partial<NewAnalyticsFact> = {}) => ({
    eventProjectionId: projection.id,
    factType: 'SERVICE_REQUEST_SUBMITTED',
    sourceEventId: newId(),
    sourceEventType: 'SERVICE_REQUEST_SUBMITTED',
    occurredAt: at,
    marketId: newId(),
    serviceRegionId: null,
    ...overrides,
  });

  test('a projection is created PENDING under a unique key and found by it', async () => {
    const key = newCode('REQUESTS_BY_MARKET');
    const created = await inTx((tx) => projections.createProjection(tx, { projectionKey: key }));
    expect(created).toMatchObject({
      projectionKey: key,
      state: 'PENDING',
      lastSourceEventId: null,
      lastSourceOccurredAt: null,
      version: 1,
    });
    expect(await inTx((tx) => projections.findProjection(tx, key))).toEqual(created);
    expect(await inTx((tx) => projections.loadProjection(tx, created.id))).toEqual(created);
    const again = await refusal(
      inTx((tx) => projections.createProjection(tx, { projectionKey: key })),
    );
    expect(again).toEqual({
      code: 'INTELLIGENCE_WRITE_CONFLICT',
      constraint: 'event_projections_projection_key_key',
    });
    await expect(
      inTx((tx) => projections.createProjection(tx, { projectionKey: 'requests by market' })),
    ).rejects.toThrow(/^createProjection: projectionKey must be an upper-case code/);
  });

  test('a state move is a compare-and-set; a stale caller is VERSION_CONFLICT and a no-op move is refused', async () => {
    const created = await inTx((tx) => projectionIn(tx, 'PENDING'));
    const current = await inTx((tx) =>
      projections.saveProjectionState(
        tx,
        testChange({
          id: created.id,
          expectedVersion: 1,
          expectedState: created.state,
          state: 'CURRENT',
        }),
      ),
    );
    expect(current).toMatchObject({ state: 'CURRENT', version: 2 });
    const stale = await appRejection(
      inTx((tx) =>
        projections.saveProjectionState(
          tx,
          testChange({
            id: created.id,
            expectedVersion: 1,
            expectedState: created.state,
            state: 'STALE',
          }),
        ),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    await expect(
      inTx((tx) =>
        projections.saveProjectionState(
          tx,
          testChange({
            id: created.id,
            expectedVersion: 2,
            expectedState: created.state,
            state: 'CURRENT',
          }),
        ),
      ),
    ).rejects.toThrow(/^saveProjectionState: state must be a state other than the current one/);
    expect(await inTx((tx) => projections.loadProjection(tx, created.id))).toEqual(current);
    const missing = await appRejection(
      inTx((tx) =>
        projections.saveProjectionState(
          tx,
          testChange({ id: newId(), expectedVersion: 1, expectedState: 'PENDING', state: 'STALE' }),
        ),
      ),
    );
    expect(missing.code).toBe('INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND');
    const raw = await refusal(
      inTx((tx) =>
        tx.query(
          "UPDATE intelligence.event_projections SET projection_key = 'OTHER' WHERE id = $1",
          [created.id],
        ),
      ),
    );
    expect(raw.constraint).toBe('event_projections_identity_fixed');
    const unknownState = await refusal(
      inTx((tx) =>
        tx.query("UPDATE intelligence.event_projections SET state = 'ACTIVE' WHERE id = $1", [
          created.id,
        ]),
      ),
    );
    expect(unknownState.constraint).toBe('event_projections_state_check');
  });

  test('invariant 2: the watermark names the newest source event, moves forward only, and is cleared on entering REBUILDING (invariant 6)', async () => {
    const projection = await inTx((tx) => projectionIn(tx, 'CURRENT'));
    const event = newId();
    const advanced = await inTx((tx) =>
      projections.advanceWatermark(tx, {
        id: projection.id,
        expectedVersion: projection.version,
        sourceEventId: event,
        occurredAt: later(10),
      }),
    );
    expect(advanced).toMatchObject({
      lastSourceEventId: event,
      lastSourceOccurredAt: later(10),
      version: projection.version + 1,
    });
    const backwards = await refusal(
      inTx((tx) =>
        projections.advanceWatermark(tx, {
          id: projection.id,
          expectedVersion: advanced.version,
          sourceEventId: newId(),
          occurredAt: later(5),
        }),
      ),
    );
    expect(backwards).toEqual({
      code: 'INTELLIGENCE_WRITE_CONFLICT',
      constraint: 'event_projections_watermark_backwards',
    });
    for (const sql of [
      'UPDATE intelligence.event_projections SET last_source_event_id = NULL, last_source_occurred_at = NULL WHERE id = $1',
      "UPDATE intelligence.event_projections SET last_source_occurred_at = last_source_occurred_at - interval '1 minute' WHERE id = $1",
    ]) {
      expect((await refusal(inTx((tx) => tx.query(sql, [projection.id])))).constraint, sql).toBe(
        'event_projections_watermark_backwards',
      );
    }
    const half = await refusal(
      inTx((tx) =>
        tx.query(
          'UPDATE intelligence.event_projections SET last_source_event_id = NULL WHERE id = $1',
          [projection.id],
        ),
      ),
    );
    expect(half.constraint).toBe('event_projections_source_check');
    const rebuilding = await inTx((tx) =>
      projections.saveProjectionState(
        tx,
        testChange({
          id: projection.id,
          expectedVersion: advanced.version,
          expectedState: projection.state,
          state: 'REBUILDING',
        }),
      ),
    );
    expect(rebuilding).toMatchObject({
      state: 'REBUILDING',
      lastSourceEventId: null,
      lastSourceOccurredAt: null,
    });
    // a rebuild re-applies from the start, so an earlier event is accepted again
    const reapplied = await inTx((tx) =>
      projections.advanceWatermark(tx, {
        id: projection.id,
        expectedVersion: rebuilding.version,
        sourceEventId: newId(),
        occurredAt: later(1),
      }),
    );
    expect(reapplied.lastSourceOccurredAt).toEqual(later(1));
  });

  test('a fact is recorded once per projection, type and source event, keeps its source reference and never changes', async () => {
    const projection = await inTx((tx) => projectionIn(tx, 'CURRENT'));
    const input = factOf(projection);
    const first = await inTx((tx) => projections.recordFact(tx, input));
    expect(first.created).toBe(true);
    expect(first.fact).toMatchObject({
      eventProjectionId: projection.id,
      factType: 'SERVICE_REQUEST_SUBMITTED',
      sourceEventId: input.sourceEventId,
      sourceEventType: 'SERVICE_REQUEST_SUBMITTED',
      occurredAt: at,
      marketId: input.marketId,
      serviceRegionId: null,
    });
    const redelivered = await inTx((tx) =>
      projections.recordFact(tx, { ...input, occurredAt: later(30) }),
    );
    expect(redelivered).toEqual({ fact: first.fact, created: false });
    const other = await inTx((tx) =>
      projections.recordFact(tx, { ...input, factType: 'REQUEST_IN_REGION' }),
    );
    expect(other.created).toBe(true);
    expect(await inTx((tx) => projections.listFacts(tx, projection.id, 10))).toHaveLength(2);
    const updated = await refusal(
      inTx((tx) =>
        tx.query("UPDATE intelligence.analytics_facts SET fact_type = 'X' WHERE id = $1", [
          first.fact.id,
        ]),
      ),
    );
    expect(updated.constraint).toBe('analytics_facts_append_only');
    const unknown = await refusal(
      inTx((tx) => projections.recordFact(tx, factOf(projection, { eventProjectionId: newId() }))),
    );
    expect(unknown).toEqual({
      code: 'INTELLIGENCE_WRITE_REJECTED',
      constraint: 'analytics_facts_event_projection_id_fkey',
    });
    await expect(
      inTx((tx) =>
        projections.recordFact(tx, factOf(projection, { sourceEventType: 'request submitted' })),
      ),
    ).rejects.toThrow(/^recordFact: sourceEventType must be an upper-case event type/);
  });

  test('invariant 6: facts are cleared only while their projection is REBUILDING, by the repository and by the schema', async () => {
    const projection = await inTx((tx) => projectionIn(tx, 'CURRENT'));
    const { fact } = await inTx((tx) => projections.recordFact(tx, factOf(projection)));
    const outside = await refusal(inTx((tx) => projections.clearFacts(tx, projection.id)));
    expect(outside.code).toBe('INTELLIGENCE_PROJECTION_NOT_REBUILDING');
    const raw = await refusal(
      inTx((tx) => tx.query('DELETE FROM intelligence.analytics_facts WHERE id = $1', [fact.id])),
    );
    expect(raw).toEqual({
      code: 'DATABASE_CONSTRAINT_VIOLATION',
      constraint: 'analytics_facts_not_rebuilding',
    });
    const missing = await appRejection(inTx((tx) => projections.clearFacts(tx, newId())));
    expect(missing.code).toBe('INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND');
    const rebuilding = await inTx((tx) =>
      projections.saveProjectionState(
        tx,
        testChange({
          id: projection.id,
          expectedVersion: projection.version,
          expectedState: projection.state,
          state: 'REBUILDING',
        }),
      ),
    );
    expect(await inTx((tx) => projections.clearFacts(tx, rebuilding.id))).toEqual({ deleted: 1 });
    expect(await inTx((tx) => projections.listFacts(tx, rebuilding.id, 10))).toEqual([]);
    // the rebuild re-derives the same fact from the same event
    const again = await inTx((tx) =>
      projections.recordFact(tx, {
        eventProjectionId: fact.eventProjectionId,
        factType: fact.factType,
        sourceEventId: fact.sourceEventId,
        sourceEventType: fact.sourceEventType,
        occurredAt: fact.occurredAt,
        marketId: fact.marketId,
        serviceRegionId: fact.serviceRegionId,
      }),
    );
    expect(again.created).toBe(true);
    expect(again.fact.sourceEventId).toBe(fact.sourceEventId);
  });

  test('invariant 6 under concurrency: a delete racing a move out of REBUILDING waits for it and is then refused', async () => {
    const projection = await inTx((tx) => projectionIn(tx, 'REBUILDING'));
    const { fact } = await inTx((tx) => projections.recordFact(tx, factOf(projection)));
    const moved = deferred();
    const release = deferred();
    const finish = db().transaction(async (tx) => {
      await projections.saveProjectionState(
        tx,
        testChange({
          id: projection.id,
          expectedVersion: projection.version,
          expectedState: projection.state,
          state: 'CURRENT',
        }),
      );
      moved.resolve();
      await release.promise;
    });
    await moved.promise;
    const deletion = refusal(
      db().transaction((tx) =>
        tx.query('DELETE FROM intelligence.analytics_facts WHERE id = $1', [fact.id]),
      ),
    );
    const waiting = async () =>
      Number(
        (
          await inTx((tx) =>
            tx.query<{ n: string }>(
              "SELECT count(*)::text AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()",
            ),
          )
        ).rows[0]?.n ?? '0',
      );
    for (let i = 0; i < 100 && (await waiting()) === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(await waiting()).toBeGreaterThan(0);
    release.resolve();
    await finish;
    expect((await deletion).constraint).toBe('analytics_facts_not_rebuilding');
    expect(await inTx((tx) => projections.listFacts(tx, projection.id, 10))).toHaveLength(1);
  });

  test('the clear guard refuses any isolation level but READ COMMITTED (the FIX-GROW-001 m-1 lesson)', async () => {
    const projection = await inTx((tx) => projectionIn(tx, 'REBUILDING'));
    const { fact } = await inTx((tx) => projections.recordFact(tx, factOf(projection)));
    for (const level of ['REPEATABLE READ', 'SERIALIZABLE']) {
      const refused = await refusal(
        db().transaction(async (tx) => {
          await tx.query(`SET TRANSACTION ISOLATION LEVEL ${level}`);
          await tx.query('DELETE FROM intelligence.analytics_facts WHERE id = $1', [fact.id]);
        }),
      );
      expect(refused.constraint, level).toBe('analytics_facts_read_committed');
    }
    expect(await inTx((tx) => projections.listFacts(tx, projection.id, 10))).toHaveLength(1);
  });

  test('projections are never deleted', async () => {
    const projection = await inTx((tx) => projectionIn(tx, 'PENDING'));
    const raw = await refusal(
      inTx((tx) =>
        tx.query('DELETE FROM intelligence.event_projections WHERE id = $1', [projection.id]),
      ),
    );
    expect(raw.constraint).toBe('event_projections_no_delete');
  });

  test('review M-1: the erasure path deletes the facts of given source events at any projection state, and only theirs', async () => {
    const current = await inTx((tx) => projectionIn(tx, 'CURRENT'));
    const other = await inTx((tx) => projectionIn(tx, 'PENDING'));
    const erased = newId();
    await inTx((tx) => projections.recordFact(tx, factOf(current, { sourceEventId: erased })));
    await inTx((tx) => projections.recordFact(tx, factOf(other, { sourceEventId: erased })));
    const { fact: kept } = await inTx((tx) => projections.recordFact(tx, factOf(current)));
    expect(await inTx((tx) => projections.deleteBySourceEvents(tx, [erased]))).toEqual({
      deleted: 2,
    });
    expect(await inTx((tx) => projections.listFacts(tx, current.id, 10))).toEqual([kept]);
    expect(await inTx((tx) => projections.listFacts(tx, other.id, 10))).toEqual([]);
    // the setting lasts one statement: a plain delete afterwards in the same transaction is refused
    const after = await refusal(
      inTx(async (tx) => {
        await projections.deleteBySourceEvents(tx, [newId()]);
        await tx.query('DELETE FROM intelligence.analytics_facts WHERE id = $1', [kept.id]);
      }),
    );
    expect(after.constraint).toBe('analytics_facts_not_rebuilding');
    await expect(
      inTx((tx) => projections.deleteBySourceEvents(tx, [erased, erased])),
    ).rejects.toThrow(
      /^deleteBySourceEvents: sourceEventIds must be 1 to 1000 distinct lowercase uuids/,
    );
  });
});
