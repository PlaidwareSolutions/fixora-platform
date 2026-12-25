import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { QueryParam, Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { consumeOnce } from '@fixora/platform-idempotency';
import { continueCorrelation, runWithContext } from '@fixora/platform-observability';
import { createPrivacyExportStorage } from '@fixora/platform-storage';
import { createMemoryObjectBytesStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { CONSUMED_EVENT_TYPES } from '../../contracts/events.js';
import { REFERRAL_REFERENCE_PATTERN } from '../../domain/value-objects/referral-reference.js';
import {
  constraintOf,
  rejection,
  useTestDatabase,
} from '../../infrastructure/repositories/engagement.test-support.js';
import { referralRepository } from '../../infrastructure/repositories/referral-repository.js';
import {
  type World,
  actorOf,
  consumerNamed,
  deliver,
  envelope,
  inContext,
  newId,
  newWorld,
} from './engagement-app.test-support.js';
import { REFERRAL_ATTRIBUTION_CONSUMER } from './consumers.js';
import { ERASURE_CONSUMERS } from './erasure.js';
import { PRIVACY_EXPORT_SECTION_FILE } from './privacy-export-section.js';
import { fingerprint, refusedWith } from './proving.test-support.js';

/**
 * FIX-ENG-008 Part A on real PostgreSQL (plan D-1 to D-5, D-7, D-10, D-11; OD-W9-09 option B: a
 * share link now, Fixora never tells the referrer who joined, no reward). One referral per person,
 * created once whatever the concurrency; the reader answers the caller's own referral in exactly
 * three fields; an attribution writes one row per referred person, moves the referral once, and
 * names the referred person in no event, audit row, log line or export of the referrer; the
 * database refuses every change the machine does not name; erasure removes a person's referral and
 * attribution rows and leaves another person's referral as it is.
 */
// the consumer of the registration event (Part B): the actor every attribution is recorded under
const ATTRIBUTOR = actorOf(REFERRAL_ATTRIBUTION_CONSUMER);
const READERS = { audit: readAuditEvents, outbox: readOutboxEvents };
const CONTEXT = () => ({ correlationId: randomUUID(), cancellation: AbortSignal.timeout(5_000) });

describe('FIX-ENG-008 Part A: referrals as a share link', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });
  let w: World | undefined;
  const world = (): World => (w ??= newWorld(db));
  const uow = <T>(work: (tx: Transaction) => Promise<T>) => inContext(() => inTx(work));
  const app = () => world().app;
  const user = (userId: string) => ({ type: 'user' as const, userId });
  const count = async (sql: string, params: QueryParam[]) =>
    Number((await uow((tx) => tx.query<{ n: string }>(sql, params))).rows[0]?.n ?? -1);

  const create = (userId: string) =>
    uow((tx) => app().commands.createReferral(tx, { actor: user(userId) }));
  const share = (userId: string) =>
    uow((tx) => app().commands.markReferralShared(tx, { actor: user(userId) }));
  const attribute = (
    reference: unknown,
    referredUserId: string = newId(),
    sourceEventId: string = newId(),
  ) =>
    uow((tx) =>
      app().commands.attributeReferral(tx, {
        actor: ATTRIBUTOR,
        reference,
        referredUserId,
        sourceEventId,
        attributedAt: world().now,
      }),
    );
  const rowOf = async (referralId: string) =>
    (
      await uow((tx) =>
        tx.query<{ state: string; version: number; attributed: boolean; shared: boolean }>(
          `SELECT state, version, attributed_at IS NOT NULL AS attributed,
                  shared_at IS NOT NULL AS shared
             FROM engagement.referrals WHERE id = $1`,
          [referralId],
        ),
      )
    ).rows[0];
  const attributionsOf = (referralId: string) =>
    count('SELECT count(*) AS n FROM engagement.referral_attributions WHERE referral_id = $1', [
      referralId,
    ]);
  /** Type and payload. The envelope's actor is the acting referrer, as on every user's command. */
  const eventsOf = async (aggregateId: string) =>
    (await readOutboxEvents(db(), { aggregateId })).map((e) => ({
      type: e.event_type,
      payload: e.payload_json,
    }));
  const auditOf = async (actorId: string, referralId: string) =>
    (await readAuditEvents(db(), { actorId })).filter((r) => r.resource_id === referralId);

  const erasure = (name: keyof typeof ERASURE_CONSUMERS) =>
    consumerNamed(world().worker.erasureConsumers, ERASURE_CONSUMERS[name]);
  /** The account's erasure cleared by Trust & Risk with its window already past (ADR-0017). */
  async function clearErasure(userId: string): Promise<void> {
    const intent = newId();
    await deliver(
      db,
      erasure('erasureRequested'),
      envelope(CONSUMED_EVENT_TYPES.ACCOUNT_ERASURE_REQUESTED, {
        intent_id: intent,
        generation: 1,
        user_id: userId,
        trigger: 'ACCOUNT_DELETION',
        requested_at: '2026-11-25T12:00:00.000Z',
      }),
    );
    await deliver(
      db,
      erasure('cleared'),
      envelope(CONSUMED_EVENT_TYPES.TRUST_RISK_DELETION_CLEARED, {
        intent_id: intent,
        generation: 1,
        source_domain: 'customer-identity',
        window_ends_at: new Date(Date.now() - 60_000).toISOString(),
        decided_at: '2026-11-25T12:00:00.000Z',
      }),
    );
  }
  const pass = () => inContext(() => world().worker.runErasureHardDeletePass({ batchSize: 50 }));

  test('D-1, D-2, D-8: the first call mints the referral, its reference, one event whose payload names no person and one audit row; a later call returns the same one and writes nothing', async () => {
    const referrer = newId();
    const first = await create(referrer);
    expect(first.outcome).toBe('created');
    expect(Object.keys(first.data).sort()).toEqual(['created_at', 'reference', 'state']);
    expect(first.data.reference).toMatch(REFERRAL_REFERENCE_PATTERN);
    expect(first.data.state).toBe('CREATED');
    const events = await eventsOf(first.aggregateId);
    expect(events.map((e) => e.type)).toEqual(['fixora.engagement.referral_created']);
    expect(Object.keys(events[0]?.payload as object).sort()).toEqual(['created_at', 'referral_id']);
    expect(JSON.stringify(events)).not.toContain(referrer);
    expect(JSON.stringify(events)).not.toContain(first.data.reference);
    const audit = await auditOf(referrer, first.aggregateId);
    expect(audit.map((r) => [r.action, r.before_summary, r.after_summary])).toEqual([
      ['engagement.referral.created', null, { state: 'CREATED', version: 1 }],
    ]);

    const before = await fingerprint(db, READERS, [referrer]);
    const again = await create(referrer);
    expect(again.outcome).toBe('unchanged');
    expect(again.aggregateId).toBe(first.aggregateId);
    expect(again.data).toEqual(first.data);
    expect(await fingerprint(db, READERS, [referrer])).toBe(before);
  });

  test('D-1: concurrent first calls of one person leave one referral, one reference, one event and one audit row', async () => {
    const referrer = newId();
    const results = await Promise.all(Array.from({ length: 6 }, () => create(referrer)));
    expect(results.filter((r) => r.outcome === 'created')).toHaveLength(1);
    expect(new Set(results.map((r) => r.data.reference)).size).toBe(1);
    expect(new Set(results.map((r) => r.aggregateId)).size).toBe(1);
    expect(
      await count('SELECT count(*) AS n FROM engagement.referrals WHERE referrer_user_id = $1', [
        referrer,
      ]),
    ).toBe(1);
    const id = results[0]?.aggregateId ?? '';
    expect(await eventsOf(id)).toHaveLength(1);
    expect(await auditOf(referrer, id)).toHaveLength(1);
  });

  test('D-3: concurrent share reports answer the same referral and move it once; concurrent sign-ups through one link each add a row and move it once', async () => {
    const referrer = newId();
    const made = await create(referrer);
    const shares = await Promise.all(Array.from({ length: 5 }, () => share(referrer)));
    expect(shares.filter((r) => r.outcome === 'changed')).toHaveLength(1);
    expect(new Set(shares.map((r) => r.data.state))).toEqual(new Set(['SHARED']));
    expect(await rowOf(made.aggregateId)).toMatchObject({ state: 'SHARED', version: 2 });
    const joined = await Promise.all(
      Array.from({ length: 5 }, () => attribute(made.data.reference)),
    );
    expect(joined).toEqual(Array.from({ length: 5 }, () => ({ outcome: 'ATTRIBUTED' })));
    expect(await rowOf(made.aggregateId)).toMatchObject({ state: 'ATTRIBUTED', version: 3 });
    expect(await attributionsOf(made.aggregateId)).toBe(5);
    expect((await auditOf(ATTRIBUTOR.id, made.aggregateId)).map((r) => r.action)).toEqual([
      'engagement.referral.attributed',
    ]);
    // a share report racing the first sign-up of an unshared link: neither is refused
    const racing = newId();
    const other = await create(racing);
    const [reported, signedUp] = await Promise.all([
      share(racing),
      attribute(other.data.reference),
    ]);
    expect(['changed', 'unchanged']).toContain(reported.outcome);
    expect(signedUp).toEqual({ outcome: 'ATTRIBUTED' });
    expect(await rowOf(other.aggregateId)).toMatchObject({ state: 'ATTRIBUTED', attributed: true });
  });

  test('two people never share a reference, and a reference is never the person', async () => {
    const references = new Set<string>();
    for (let i = 0; i < 20; i += 1) {
      const person = newId();
      const { data } = await create(person);
      expect(data.reference).not.toContain(person.replaceAll('-', '').slice(0, 8));
      references.add(data.reference);
    }
    expect(references.size).toBe(20);
  });

  test('D-5: GetReferral answers the caller’s own referral in exactly three fields, and a person with none the not-found answer, whoever else has one', async () => {
    const referrer = newId();
    const made = await create(referrer);
    const read = await inContext(() => app().queries.getReferral(referrer));
    expect(read).toEqual(made.data);
    expect(Object.keys(read).sort()).toEqual(['created_at', 'reference', 'state']);
    expect(await refusedWith(inContext(() => app().queries.getReferral(newId())))).toBe(
      'ENGAGEMENT_REFERRAL_NOT_FOUND',
    );
    expect(await refusedWith(inContext(() => app().queries.getReferral('not-a-uuid')))).toBe(
      'ENGAGEMENT_REQUEST_INVALID',
    );
  });

  test('D-3: a share moves CREATED to SHARED once with one audit row and no event; a repeat changes nothing; a person with no referral gets the not-found answer', async () => {
    const referrer = newId();
    const made = await create(referrer);
    const shared = await share(referrer);
    expect(shared.outcome).toBe('changed');
    expect(shared.data).toEqual({ ...made.data, state: 'SHARED' });
    expect(await rowOf(made.aggregateId)).toEqual({
      state: 'SHARED',
      version: 2,
      attributed: false,
      shared: true,
    });
    const before = await fingerprint(db, READERS, [referrer]);
    expect((await share(referrer)).outcome).toBe('unchanged');
    expect(await fingerprint(db, READERS, [referrer])).toBe(before);
    expect((await eventsOf(made.aggregateId)).map((e) => e.type)).toEqual([
      'fixora.engagement.referral_created',
    ]);
    expect((await auditOf(referrer, made.aggregateId)).map((r) => r.action).sort()).toEqual([
      'engagement.referral.created',
      'engagement.referral.shared',
    ]);
    const nobody = newId();
    expect(await refusedWith(share(nobody))).toBe('ENGAGEMENT_REFERRAL_NOT_FOUND');
    expect(
      await count('SELECT count(*) AS n FROM engagement.referrals WHERE referrer_user_id = $1', [
        nobody,
      ]),
    ).toBe(0);
  });

  test('D-7: a missing, malformed or unknown reference, the referrer’s own, and a person or an event already attributed write nothing and fail nothing', async () => {
    const referrer = newId();
    const made = await create(referrer);
    const other = await create(newId());
    const referred = newId();
    const eventId = newId();
    expect(await attribute(made.data.reference, referred, eventId)).toEqual({
      outcome: 'ATTRIBUTED',
    });
    const before = await fingerprint(db, READERS, [referrer, referred]);
    for (const bad of [
      undefined,
      null,
      '',
      42,
      {},
      made.data.reference.slice(1),
      `${made.data.reference}A`,
      `${made.data.reference.slice(0, 26)}!`,
      ` ${made.data.reference.slice(1)}`,
      "' OR 1=1 --",
    ]) {
      expect(await attribute(bad), JSON.stringify(bad)).toEqual({ outcome: 'NO_REFERENCE' });
    }
    // well-formed and never issued
    expect(await attribute('A'.repeat(27))).toEqual({ outcome: 'UNKNOWN_REFERENCE' });
    expect(await attribute(made.data.reference, referrer)).toEqual({ outcome: 'OWN_REFERENCE' });
    // first reference wins: the same person through another link, and the same event again
    expect(await attribute(other.data.reference, referred)).toEqual({
      outcome: 'ALREADY_ATTRIBUTED',
    });
    expect(await attribute(made.data.reference, referred, eventId)).toEqual({
      outcome: 'ALREADY_ATTRIBUTED',
    });
    expect(await attribute(other.data.reference, newId(), eventId)).toEqual({
      outcome: 'ALREADY_ATTRIBUTED',
    });
    expect(await fingerprint(db, READERS, [referrer, referred])).toBe(before);
    expect(await rowOf(other.aggregateId)).toMatchObject({ state: 'CREATED', version: 1 });
  });

  test('D-3, D-4, OD-W9-09: the first sign-up moves the referral to ATTRIBUTED from CREATED or SHARED; later ones add a row and change nothing the referrer can see; no event, audit row or log line names a referred person', async () => {
    const referrer = newId();
    const made = await create(referrer);
    const unshared = await create(newId());
    await share(referrer);
    const referred = [newId(), newId(), newId()];
    expect(await attribute(made.data.reference, referred[0])).toEqual({ outcome: 'ATTRIBUTED' });
    const afterFirst = await inContext(() => app().queries.getReferral(referrer));
    expect(afterFirst).toEqual({ ...made.data, state: 'ATTRIBUTED' });
    const row = await rowOf(made.aggregateId);
    expect(row).toEqual({ state: 'ATTRIBUTED', version: 3, attributed: true, shared: true });
    expect(await attribute(made.data.reference, referred[1])).toEqual({ outcome: 'ATTRIBUTED' });
    expect(await attribute(made.data.reference, referred[2])).toEqual({ outcome: 'ATTRIBUTED' });
    // the second and third joined: the referral, and so the reader's answer, did not change
    expect(await rowOf(made.aggregateId)).toEqual(row);
    expect(await inContext(() => app().queries.getReferral(referrer))).toEqual(afterFirst);
    expect(await attributionsOf(made.aggregateId)).toBe(3);
    // a share after an attribution is not a move back
    expect((await share(referrer)).outcome).toBe('unchanged');
    expect(await rowOf(made.aggregateId)).toEqual(row);
    // a link passed on without the share sheet
    expect(await attribute(unshared.data.reference)).toEqual({ outcome: 'ATTRIBUTED' });
    expect(await rowOf(unshared.aggregateId)).toEqual({
      state: 'ATTRIBUTED',
      version: 2,
      attributed: true,
      shared: false,
    });

    const events = await eventsOf(made.aggregateId);
    expect(events.map((e) => e.type)).toEqual(['fixora.engagement.referral_created']);
    const audit = [
      ...(await auditOf(referrer, made.aggregateId)),
      ...(await auditOf(ATTRIBUTOR.id, made.aggregateId)),
    ];
    expect(audit.map((r) => r.action).sort()).toEqual([
      'engagement.referral.attributed',
      'engagement.referral.created',
      'engagement.referral.shared',
    ]);
    for (const person of referred) {
      expect(await readAuditEvents(db(), { actorId: person })).toEqual([]);
      expect(await readOutboxEvents(db(), { aggregateId: person })).toEqual([]);
    }
    // the referrer is the actor of their own two rows and appears nowhere else; a referred person
    // and the reference appear nowhere at all
    const summaries = audit.map((r) => [
      r.resource_id,
      r.before_summary,
      r.after_summary,
      r.reason,
    ]);
    const written = JSON.stringify([events, summaries, world().logs.records]);
    for (const needle of [...referred, referrer, made.data.reference]) {
      expect(written).not.toContain(needle);
    }
    expect(JSON.stringify(audit)).not.toContain(referred[0]);
    expect(
      audit
        .filter((r) => r.actor_id === referrer)
        .map((r) => r.action)
        .sort(),
    ).toEqual(['engagement.referral.created', 'engagement.referral.shared']);
  });

  test('D-7, D-10: nothing is created for, or attributed to or through, a person whose erasure is cleared', async () => {
    const leaving = newId();
    const made = await create(leaving);
    const staying = await create(newId());
    const gone = newId();
    await clearErasure(leaving);
    await clearErasure(gone);
    const before = await fingerprint(db, READERS, [leaving, gone]);
    expect(await attribute(made.data.reference)).toEqual({ outcome: 'ERASURE_UNDERWAY' });
    expect(await attribute(staying.data.reference, gone)).toEqual({ outcome: 'ERASURE_UNDERWAY' });
    expect(await refusedWith(create(gone))).toBe('ENGAGEMENT_ACTOR_NOT_PERMITTED');
    expect(await fingerprint(db, READERS, [leaving, gone])).toBe(before);
  });

  test('section 5: the database refuses a changed referrer or reference, a move the machine does not name, a second referral of one person, and any change or delete of an attribution', async () => {
    const referrer = newId();
    const made = await create(referrer);
    const id = made.aggregateId;
    const referred = newId();
    await attribute(made.data.reference, referred);
    const refused = async (sql: string, params: QueryParam[]) =>
      constraintOf(await rejection(uow((tx) => tx.query(sql, params))));
    const bump = 'version = version + 1';
    expect(
      await refused(
        `UPDATE engagement.referrals SET referrer_user_id = $2, ${bump} WHERE id = $1`,
        [id, newId()],
      ),
    ).toBe('referrals_identity_fixed');
    expect(
      await refused(`UPDATE engagement.referrals SET reference = $2, ${bump} WHERE id = $1`, [
        id,
        'B'.repeat(27),
      ]),
    ).toBe('referrals_identity_fixed');
    // ATTRIBUTED is where the machine ends: no way back, and no state the owner has not named
    expect(
      await refused(
        `UPDATE engagement.referrals SET state = 'SHARED', attributed_at = NULL, shared_at = now(), ${bump} WHERE id = $1`,
        [id],
      ),
    ).toBe('referrals_state_move');
    for (const state of ['QUALIFIED', 'EXPIRED']) {
      expect(
        await refused(`UPDATE engagement.referrals SET state = $2, ${bump} WHERE id = $1`, [
          id,
          state,
        ]),
        state,
      ).toBe('referrals_state_move');
      expect(
        await refused(
          `INSERT INTO engagement.referrals (id, referrer_user_id, reference, state, created_at)
           VALUES ($1, $2, $3, $4, now())`,
          [newId(), newId(), 'D'.repeat(27), state],
        ),
        state,
      ).toBe('referrals_insert_guard');
    }
    // no row is born shared or attributed, or at a later version
    for (const [columns, values] of [
      ['state, attributed_at', "'ATTRIBUTED', now()"],
      ['state, shared_at', "'SHARED', now()"],
      ['version', '2'],
    ]) {
      expect(
        await refused(
          `INSERT INTO engagement.referrals (id, referrer_user_id, reference, created_at, ${String(columns)})
           VALUES ($1, $2, $3, now(), ${String(values)})`,
          [newId(), newId(), 'E'.repeat(27)],
        ),
        columns,
      ).toBe('referrals_insert_guard');
    }
    // a share instant is written with the move to SHARED and never afterwards
    expect(
      await refused(`UPDATE engagement.referrals SET shared_at = now(), ${bump} WHERE id = $1`, [
        id,
      ]),
    ).toBe('referrals_shared_fixed');
    const sharer = newId();
    const sharedOnce = await create(sharer);
    await share(sharer);
    expect(
      await refused(
        `UPDATE engagement.referrals SET shared_at = shared_at + interval '1 hour', ${bump} WHERE id = $1`,
        [sharedOnce.aggregateId],
      ),
    ).toBe('referrals_shared_fixed');
    expect(
      await refused(
        "UPDATE engagement.referrals SET attributed_at = now() + interval '1 day', version = version + 1 WHERE id = $1",
        [id],
      ),
    ).toBe('referrals_attributed_fixed');
    expect(
      await refused('UPDATE engagement.referrals SET updated_at = now() WHERE id = $1', [id]),
    ).toBe('referrals_version_step');
    expect(
      await refused(
        `INSERT INTO engagement.referrals (id, referrer_user_id, reference, created_at)
         VALUES ($1, $2, $3, now())`,
        [newId(), referrer, 'C'.repeat(27)],
      ),
    ).toBe('referrals_referrer_key');
    expect(
      await refused(
        `INSERT INTO engagement.referrals (id, referrer_user_id, reference, created_at)
         VALUES ($1, $2, $3, now())`,
        [newId(), newId(), 'short'],
      ),
    ).toBe('referrals_reference_check');
    expect(await refused('DELETE FROM engagement.referrals WHERE id = $1', [id])).toBe(
      'referrals_no_delete',
    );
    expect(await refused('TRUNCATE engagement.referrals CASCADE', [])).toBeDefined();
    expect(
      await refused(
        'UPDATE engagement.referral_attributions SET referred_user_id = $2 WHERE referral_id = $1',
        [id, newId()],
      ),
    ).toBeDefined();
    expect(
      await refused('DELETE FROM engagement.referral_attributions WHERE referral_id = $1', [id]),
    ).toBe('referral_attributions_no_delete');
    expect(await rowOf(id)).toMatchObject({ state: 'ATTRIBUTED', version: 2 });
    expect(await attributionsOf(id)).toBe(1);
    // the repository saves only a change an operation returned (FIX-ENG-003 D-2)
    await expect(
      uow((tx) =>
        referralRepository.saveReferral(tx, {
          id,
          state: 'CREATED',
          sharedAt: null,
          attributedAt: null,
          version: 2,
        } as never),
      ),
    ).rejects.toThrow(/a change a state-machine operation returned/);
  });

  test('D-11: the export holds the person’s own referral in three fields; a referred person’s export names no referral, reference or referrer', async () => {
    const referrer = newId();
    const made = await create(referrer);
    const referred = newId();
    await attribute(made.data.reference, referred);
    const storage = createPrivacyExportStorage(createMemoryObjectBytesStore());
    const consumer = world().worker.privacyExportConsumer({
      storage,
      storageTimeoutMs: 5_000,
      exportState: () => Promise.resolve('open'),
    });
    const sectionOf = async (userId: string) => {
      const exportId = newId();
      await deliver(
        db,
        consumer,
        envelope(CONSUMED_EVENT_TYPES.PRIVACY_EXPORT_REQUESTED, {
          export_id: exportId,
          user_id: userId,
          requested_at: '2026-11-25T12:00:00.000Z',
        }),
      );
      const bytes = await storage.read(exportId, PRIVACY_EXPORT_SECTION_FILE, CONTEXT());
      return new TextDecoder().decode(bytes ?? new Uint8Array());
    };
    const mine = await sectionOf(referrer);
    const section = JSON.parse(mine) as { referrals: Record<string, unknown>[] };
    expect(section.referrals).toHaveLength(1);
    expect(Object.keys(section.referrals[0] ?? {}).sort()).toEqual([
      'created_at',
      'reference',
      'state',
    ]);
    expect(section.referrals[0]).toMatchObject({
      reference: made.data.reference,
      state: 'ATTRIBUTED',
    });
    expect(mine).not.toContain(referred);
    expect(mine).not.toContain('attributed_at');
    const theirs = await sectionOf(referred);
    expect((JSON.parse(theirs) as { referrals: unknown[] }).referrals).toEqual([]);
    for (const needle of [referrer, made.aggregateId, made.data.reference]) {
      expect(theirs).not.toContain(needle);
    }
  });

  test('D-10: erasing a referred person removes their attribution row and leaves the referral as it is; erasing the referrer removes the referral with every attribution row', async () => {
    const referrer = newId();
    const made = await create(referrer);
    const bystander = await create(newId());
    const [leaving, staying] = [newId(), newId()];
    await attribute(made.data.reference, leaving);
    await attribute(made.data.reference, staying);
    await attribute(bystander.data.reference);
    const row = await rowOf(made.aggregateId);

    await clearErasure(leaving);
    await pass();
    expect(
      await count(
        'SELECT count(*) AS n FROM engagement.referral_attributions WHERE referred_user_id = $1',
        [leaving],
      ),
    ).toBe(0);
    // reverting the state would tell the referrer that the person left
    expect(await rowOf(made.aggregateId)).toEqual(row);
    expect(await attributionsOf(made.aggregateId)).toBe(1);

    await clearErasure(referrer);
    expect(await pass()).toMatchObject({ erased: 1, retained: 0 });
    expect(await pass()).toMatchObject({ erased: 0, retained: 0 });
    expect(await rowOf(made.aggregateId)).toBeUndefined();
    expect(await attributionsOf(made.aggregateId)).toBe(0);
    expect(
      await count(
        'SELECT count(*) AS n FROM engagement.referral_attributions WHERE referred_user_id = $1',
        [staying],
      ),
    ).toBe(0);
    // another person's referral and its attribution are untouched
    expect(await rowOf(bystander.aggregateId)).toMatchObject({ state: 'ATTRIBUTED' });
    expect(await attributionsOf(bystander.aggregateId)).toBe(1);
    // the audit rows stay (they name the referral, never a person in a summary)
    expect((await auditOf(referrer, made.aggregateId)).length).toBeGreaterThan(0);
    // the erased referrer's link attributes nothing afterwards
    expect(await attribute(made.data.reference)).toEqual({ outcome: 'UNKNOWN_REFERENCE' });
  });

  describe('Part B: the consumer of USER_REGISTERED', () => {
    const consumer = () => consumerNamed(world().worker.consumers, REFERRAL_ATTRIBUTION_CONSUMER);
    const registered = (userId: string, reference?: unknown, version = 2) =>
      envelope(
        CONSUMED_EVENT_TYPES.USER_REGISTERED,
        {
          user_id: userId,
          account_status: 'PENDING_VERIFICATION',
          user_version: 1,
          ...(reference === undefined ? {} : { referral_reference: reference }),
        },
        { event_version: version, aggregate_type: 'User', aggregate_id: userId, actor_id: userId },
      );

    test('D-7: a sign-up through a link is attributed once, under the consumer’s own actor; a duplicate, a concurrent and a marker-less delivery add nothing', async () => {
      const referrer = newId();
      const made = await create(referrer);
      const joined = newId();
      const event = registered(joined, made.data.reference);
      const c = consumer();
      const [first, concurrent] = await Promise.all([deliver(db, c, event), deliver(db, c, event)]);
      expect([first.outcome, concurrent.outcome].sort()).toEqual(['applied', 'duplicate']);
      expect((await deliver(db, c, event)).outcome).toBe('duplicate');
      expect(await uow((tx) => c.handle(tx, event))).toBe('applied');
      const rows = (
        await uow((tx) =>
          tx.query<{ referred_user_id: string; source_event_id: string; at: Date }>(
            `SELECT referred_user_id, source_event_id, attributed_at AS at
               FROM engagement.referral_attributions WHERE referral_id = $1`,
            [made.aggregateId],
          ),
        )
      ).rows;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ referred_user_id: joined, source_event_id: event.event_id });
      expect(await rowOf(made.aggregateId)).toMatchObject({ state: 'ATTRIBUTED', version: 2 });
      expect((await auditOf(actorOf(c.name).id, made.aggregateId)).map((r) => r.action)).toEqual([
        'engagement.referral.attributed',
      ]);
      expect(await inContext(() => app().queries.getReferral(referrer))).toEqual({
        ...made.data,
        state: 'ATTRIBUTED',
      });
    });

    test('D-6, D-7: a sign-up with no reference, a version 1 event, and any reference that is malformed, unknown or the person’s own is settled, writes nothing and never fails', async () => {
      const referrer = newId();
      const made = await create(referrer);
      const c = consumer();
      const before = await fingerprint(db, READERS, [referrer]);
      const cases: [string, ReturnType<typeof registered>][] = [
        ['none', registered(newId())],
        ['version 1', registered(newId(), undefined, 1)],
        ['unknown', registered(newId(), 'Z'.repeat(27))],
        ['own', registered(referrer, made.data.reference)],
        ['too long', registered(newId(), `${made.data.reference}A`)],
        ['a number', registered(newId(), 42)],
        ['null', registered(newId(), null)],
        ['an object', registered(newId(), { reference: made.data.reference })],
        ['sql', registered(newId(), "' OR 1=1 --")],
      ];
      for (const [label, event] of cases) {
        const delivered = await deliver(db, c, event);
        expect([delivered.outcome, 'result' in delivered ? delivered.result : null], label).toEqual(
          ['applied', 'applied'],
        );
      }
      expect(await fingerprint(db, READERS, [referrer])).toBe(before);
      expect(await rowOf(made.aggregateId)).toMatchObject({ state: 'CREATED', version: 1 });
    });

    test('no log line of the consumer carries the reference, the referral or either person; run as the worker runs it, no audit row or log line of the attribution carries the sign-up’s correlation or its event (review M1)', async () => {
      const referrer = newId();
      const made = await create(referrer);
      const joined = newId();
      const event = registered(joined, made.data.reference);
      const c = consumer();
      // the runner's unit of work: the event's correlation, the event as causation
      const delivered = await runWithContext(
        continueCorrelation(
          { correlation_id: event.correlation_id },
          { causation_id: event.event_id },
        ),
        () =>
          db().transaction((tx) =>
            consumeOnce(tx, { consumer: c.name, event }, (handlerTx) => c.handle(handlerTx, event)),
          ),
      );
      expect(delivered).toMatchObject({ outcome: 'applied', result: 'applied' });
      await deliver(db, c, registered(newId(), 'Y'.repeat(27)));
      const audit = await auditOf(actorOf(c.name).id, made.aggregateId);
      expect(audit.map((r) => r.action)).toEqual(['engagement.referral.attributed']);
      expect(audit[0]?.correlation_id).toMatch(/^[0-9a-f-]{36}$/);
      expect(audit[0]?.correlation_id).not.toBe(event.correlation_id);
      const lines = world().logs.records.filter(
        (r) => (r as { consumer?: string }).consumer === REFERRAL_ATTRIBUTION_CONSUMER,
      );
      expect(lines.map((r) => (r as { reason?: string }).reason)).toEqual(
        expect.arrayContaining(['ATTRIBUTED', 'UNKNOWN_REFERENCE']),
      );
      const text = JSON.stringify(world().logs.records);
      for (const needle of [
        made.data.reference,
        'Y'.repeat(27),
        joined,
        referrer,
        made.aggregateId,
        event.correlation_id,
        event.event_id,
      ]) {
        expect(text).not.toContain(needle);
      }
      expect(JSON.stringify(audit)).not.toContain(event.event_id);
    });
  });
});
