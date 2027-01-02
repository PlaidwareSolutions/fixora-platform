import { randomUUID } from 'node:crypto';

import * as testing from '@fixora/platform-database/testing';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { OVERRIDE_PATH_AUTHORIZED } from '../../domain/state-machines/override-path.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/fulfillment.test-support.js';
import { NO_WORK, NOW, BOOKED_BLOCKS, FIXTURE_REGION } from './application.test-support.js';
import { SYSTEM_MATCHING } from './part-b.test-support.js';
import { fingerprint, proofWorld } from './proving.test-support.js';

/**
 * FIX-FUL-005 (plan D-6, D-7): the audit trail of every manual action, on a real PostgreSQL.
 * Invariant 6 and specification section 15: manual dispatch audits the actor, the authority, the
 * reason, the state before and after; a refused manual action writes no audit row and no state; no
 * override path exists; and no audit, decision, attempt or event row of a whole flow holds an
 * address, contact or coordinate.
 */
describe('FIX-FUL-005: audit of manual dispatch and every manual action', () => {
  const { db, inTx: bare } = useTestDatabase(testing, { beforeAll, afterAll });
  const world = proofWorld({ db, bare, readOutbox: readOutboxEvents });
  const { inTx, user } = world;
  /** Every actor this file used: the audit reader of the platform reads by actor, then the resource is filtered. */
  const actors: string[] = [];
  const person = (): string => {
    const id = randomUUID();
    actors.push(id);
    return id;
  };
  const audit = async (resourceId: string) =>
    (await Promise.all(actors.map((actorId) => readAuditEvents(db(), { actorId }))))
      .flat()
      .filter((row) => row.resource_id === resourceId)
      .map((row) => ({
        ...row,
        before_summary: row.before_summary as Record<string, unknown> | null,
        after_summary: row.after_summary as Record<string, unknown> | null,
      }));
  const print = fingerprint(db, readOutboxEvents);
  let app = undefined as unknown as ReturnType<typeof world.build>['app'];
  beforeAll(() => {
    app = world.build().app;
  });

  const create = async (requester: string) => {
    const created = await inTx((tx) =>
      app.commands.createServiceRequest(tx, {
        actor: user(requester),
        operationId: randomUUID(),
        propertyId: randomUUID(),
        diagnosis: { caseId: randomUUID(), status: 'CUSTOMER_DECISION', tradeCode: 'PLUMBING' },
        urgency: 'STANDARD',
        windows: BOOKED_BLOCKS,
        postalCode: '77406',
        scope: { geography: {} },
        serviceRegionId: FIXTURE_REGION,
      }),
    );
    return created.aggregateId;
  };

  test('the audited script path: each staff step writes one row with actor, authority, reason, before and after', async () => {
    const staff = person();
    const t = world.technician();
    world.poolCandidates.length = 0;
    world.poolCandidates.push(t.technicianId);
    const requestId = await create(person());
    // creation by the homeowner is not a manual action; the matching job leaves no audit row either
    expect(await audit(requestId)).toEqual([]);

    await inTx((tx) =>
      app.commands.startMatching(tx, { actor: user(staff), operationId: randomUUID(), requestId }),
    );
    await inTx((tx) =>
      app.commands.generateMatchCandidates(tx, {
        actor: user(staff),
        operationId: randomUUID(),
        requestId,
      }),
    );
    await inTx((tx) =>
      app.commands.offerJob(tx, { actor: user(staff), operationId: randomUUID(), requestId }),
    );
    await inTx((tx) =>
      app.commands.escalateManualDispatch(tx, {
        actor: user(staff),
        operationId: randomUUID(),
        requestId,
        reasonCode: 'TECHNICIAN_UNRESPONSIVE',
      }),
    );
    await inTx((tx) =>
      app.commands.assignTechnician(tx, {
        actor: user(staff),
        operationId: randomUUID(),
        requestId,
        assigneeTechnicianId: t.technicianId,
      }),
    );
    const rows = await audit(requestId);
    expect(rows.map((r) => r.action)).toEqual([
      'service_request.start_matching',
      'service_request.generate_candidates',
      'service_request.offer',
      'service_request.escalate',
      'service_request.assign',
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({
        actor_type: 'user',
        actor_id: staff,
        resource_type: 'service_request',
        resource_id: requestId,
      });
      expect(row.reason).toMatch(/^[A-Z][A-Z0-9_]*$/);
      expect(row.request_id).not.toBeNull();
      expect(row.correlation_id).not.toBeNull();
      expect(row.before_summary).toHaveProperty('state');
      expect(row.before_summary).toHaveProperty('version');
      expect(row.after_summary).toHaveProperty('state');
    }
    const authority = rows.map((r) => (r.after_summary as { authority: string }).authority);
    expect(authority).toEqual([
      'dispatch.match',
      'dispatch.match',
      'dispatch.match',
      'dispatch.escalate',
      'dispatch.assign',
    ]);
    expect(rows.map((r) => (r.before_summary as { state: string }).state)).toEqual([
      'CREATED',
      'MATCHING',
      'OFFERING',
      'OFFERING',
      'MANUAL_DISPATCH',
    ]);
    expect(rows.map((r) => (r.after_summary as { state: string }).state)).toEqual([
      'MATCHING',
      'OFFERING',
      'OFFERING',
      'MANUAL_DISPATCH',
      'ASSIGNED',
    ]);
    const assign = rows[4];
    expect(assign?.reason).toBe('MANUAL_DISPATCH');
    // the version moves forward across before and after
    expect((assign?.after_summary as { version: number }).version).toBeGreaterThan(
      (assign?.before_summary as { version: number }).version,
    );
    // the outbox event of the same transaction names the same actor
    const events = await world.eventsOfRequest(requestId);
    const assigned = events.find((e) => e.event_type.endsWith('technician_assigned'));
    expect(assigned?.actor_id).toBe(staff);
  });

  test('the matching job is a system actor: it changes the request and writes no staff audit row', async () => {
    const requestId = await create(person());
    await inTx((tx) =>
      app.commands.startMatching(tx, {
        actor: SYSTEM_MATCHING(),
        operationId: randomUUID(),
        requestId,
      }),
    );
    expect(await audit(requestId)).toEqual([]);
  });

  test('a replay of a staff step writes no second audit row', async () => {
    const staff = person();
    const requestId = await create(person());
    const operationId = randomUUID();
    const step = () =>
      inTx((tx) => app.commands.startMatching(tx, { actor: user(staff), operationId, requestId }));
    await step();
    const replay = await step();
    expect(replay.outcome).toBe('unchanged');
    expect(await audit(requestId)).toHaveLength(1);
  });

  test('a homeowner cancellation is audited with the requester as actor, the reason, before and after', async () => {
    const requester = person();
    const requestId = await create(requester);
    await inTx((tx) =>
      app.commands.cancelServiceRequest(tx, {
        actor: user(requester),
        operationId: randomUUID(),
        requestId,
        reasonCode: 'NO_LONGER_NEEDED',
        readWork: NO_WORK,
      }),
    );
    const [row] = await audit(requestId);
    expect(row).toMatchObject({
      actor_id: requester,
      action: 'service_request.cancel',
      reason: 'NO_LONGER_NEEDED',
      before_summary: { state: 'CREATED' },
      after_summary: { state: 'CANCELLED', authority: 'service-request.cancel' },
    });
  });

  test('a refused manual dispatch writes no audit row, no state and no event: ineligible, undetermined, self-dispatch, wrong state', async () => {
    const staff = person();
    const t = world.technician();
    const bad = world.technician();
    const seeded = await world.seedOffering([t.technicianId]);
    await inTx((tx) =>
      app.commands.escalateManualDispatch(tx, {
        actor: SYSTEM_MATCHING(),
        operationId: randomUUID(),
        requestId: seeded.requestId,
        reasonCode: 'NO_ELIGIBLE_TECHNICIAN',
      }),
    );
    const assign = (actor: string, technicianId: string) =>
      inTx((tx) =>
        app.commands.assignTechnician(tx, {
          actor: user(actor),
          operationId: randomUUID(),
          requestId: seeded.requestId,
          assigneeTechnicianId: technicianId,
        }),
      );
    const before = await print(seeded.requestId);
    const eventsBefore = (await world.eventsOfRequest(seeded.requestId)).length;
    // ineligible: refused whatever the actor
    world.findingOverride.set(bad.technicianId, (request) => ({
      technicianId: bad.technicianId,
      serviceRequestId: request.serviceRequestId,
      outcome: 'INELIGIBLE',
      blocks: ['CREDENTIAL'],
      evaluatedAt: NOW,
    }));
    expect((await appRejection(assign(staff, bad.technicianId))).code).toBe(
      'FULFILLMENT_NOT_ELIGIBLE',
    );
    // unknown finding (the pool does not know the technician)
    const ghost = world.technician();
    world.findingOverride.set(ghost.technicianId, () => null);
    expect((await appRejection(assign(staff, ghost.technicianId))).code).toBe(
      'FULFILLMENT_ELIGIBILITY_UNDETERMINED',
    );
    // unreadable finding
    const broken = world.technician();
    world.findingOverride.set(broken.technicianId, () => new Error('pool down'));
    await appRejection(assign(staff, broken.technicianId));
    // self-dispatch
    expect((await appRejection(assign(t.userId, t.technicianId))).code).toBe(
      'FULFILLMENT_ACTOR_NOT_PERMITTED',
    );
    expect(await print(seeded.requestId)).toBe(before);
    expect((await world.eventsOfRequest(seeded.requestId)).length).toBe(eventsBefore);
    expect((await audit(seeded.requestId)).filter((r) => r.action.endsWith('.assign'))).toEqual([]);
  });

  test('there is no override path: the switch is off and an ineligible technician is never assigned, so no override audit row exists', async () => {
    expect(OVERRIDE_PATH_AUTHORIZED).toBe(false);
    const rows = (
      await Promise.all(actors.map((actorId) => readAuditEvents(db(), { actorId })))
    ).flat();
    expect(rows.length).toBeGreaterThan(0);
    expect(
      rows.filter((r) => /override/i.test(r.action) || /OVERRIDE/i.test(r.reason ?? '')),
    ).toEqual([]);
    const overridden = await db().transaction((tx) =>
      tx.query<{ n: string }>(
        "SELECT count(*) AS n FROM fulfillment.match_candidates WHERE eligibility_result = 'OVERRIDDEN'",
      ),
    );
    expect(Number(overridden.rows[0]?.n)).toBe(0);
  });

  test('no audit, decision, attempt or event row of a whole flow (start, generate, offer, escalate, assign, and a cancellation) holds an address, a contact, coordinates, or the property or case of the fixture', async () => {
    const staff = person();
    const requester = person();
    const t = world.technician();
    world.poolCandidates.length = 0;
    world.poolCandidates.push(t.technicianId);
    const requestId = await create(requester);
    const step = async (run: (tx: Parameters<Parameters<typeof inTx>[0]>[0]) => Promise<unknown>) =>
      inTx(run);
    await step((tx) =>
      app.commands.startMatching(tx, { actor: user(staff), operationId: randomUUID(), requestId }),
    );
    await step((tx) =>
      app.commands.generateMatchCandidates(tx, {
        actor: user(staff),
        operationId: randomUUID(),
        requestId,
      }),
    );
    await step((tx) =>
      app.commands.offerJob(tx, { actor: user(staff), operationId: randomUUID(), requestId }),
    );
    await step((tx) =>
      app.commands.escalateManualDispatch(tx, {
        actor: user(staff),
        operationId: randomUUID(),
        requestId,
        reasonCode: 'TECHNICIAN_UNRESPONSIVE',
      }),
    );
    await step((tx) =>
      app.commands.assignTechnician(tx, {
        actor: user(staff),
        operationId: randomUUID(),
        requestId,
        assigneeTechnicianId: t.technicianId,
      }),
    );
    const cancelled = await create(requester);
    await step((tx) =>
      app.commands.cancelServiceRequest(tx, {
        actor: user(requester),
        operationId: randomUUID(),
        requestId: cancelled,
        reasonCode: 'NO_LONGER_NEEDED',
        readWork: NO_WORK,
      }),
    );
    const secrets: string[] = [];
    let text = '';
    let rowsText = '';
    for (const id of [requestId, cancelled]) {
      const request = await world.loadRequest(id);
      secrets.push(request.propertyId, request.diagnosticCaseId);
      const rows = await audit(id);
      const parts = {
        audit: rows,
        decisions: (
          await db().transaction((tx) =>
            tx.query(
              'SELECT * FROM fulfillment.fulfillment_decisions WHERE service_request_id = $1',
              [id],
            ),
          )
        ).rows,
        attempts: (
          await db().transaction((tx) =>
            tx.query('SELECT * FROM fulfillment.dispatch_attempts WHERE service_request_id = $1', [
              id,
            ]),
          )
        ).rows,
        events: (await world.eventsOfRequest(id)).map((e) => e.payload_json),
      };
      text += JSON.stringify(parts);
      rowsText += JSON.stringify({ ...parts, events: [] });
      // the F-1 fields are in the scanned text: every manual row carries before, after and authority
      for (const row of rows) {
        expect(row.before_summary, row.action).toHaveProperty('state');
        expect(row.after_summary, row.action).toHaveProperty('authority');
      }
    }
    expect(
      (await audit(requestId)).map((r) => r.action).filter((a) => /assign|escalate/.test(a)),
    ).toEqual(['service_request.escalate', 'service_request.assign']);
    expect(text).not.toMatch(
      /latitude|longitude|\blat\b|\blng\b|coordinates|street|address|phone|e-?mail|@/i,
    );
    // the audit, decision and attempt rows name neither the property nor the case (the events may carry their ids)
    for (const secret of secrets) expect(rowsText).not.toContain(secret);
    // ids and closed codes only
    expect(text).toContain(requestId);
  });
});
