import { randomUUID } from 'node:crypto';

import { recordAuditEvent } from '@fixora/platform-audit';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { isAppError } from '@fixora/platform-errors';
import { systemActorId } from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  AI_WORKER_KEY,
  type DiagnosisApplication,
  type PropertyContext,
  createDiagnosisApplication,
  createDiagnosisBookingReader,
  createStaticMediaConsent,
  createStaticPropertyAccess,
  createStaticSafetyPolicy,
} from '../../contracts/application.js';
import {
  type TestHandle,
  closeTestDatabase,
  newId,
  openTestDatabase,
  testOutbox,
} from '../../infrastructure/repositories/diagnosis.test-support.js';
import { confirmed } from './safety-answers.test-support.js';

/**
 * Amendment A-57, on a real PostgreSQL through the commands: whoever starts or decides a review is
 * independent of the case (not the person who asked for it, not of the household of its home), and a
 * case whose named reviewer is not does not get stuck: an independent reviewer takes the review over.
 * Every refusal is followed by a check that nothing was written.
 */
const worker = { type: 'system', id: systemActorId(AI_WORKER_KEY) } as const;
const user = (id: string) => ({ type: 'user', userId: id }) as const;
const ALLOW = {
  policyName: 'diagnosis.safety-check',
  policyVersion: 'v1',
  outcome: 'allow',
  reasonCodes: ['NO_REVIEW_REQUIRED_BY_VERSION'],
} as const;
const DENY = { ...ALLOW, policyVersion: 'v2', outcome: 'deny', reasonCodes: ['TEST'] } as const;
const FORBIDDEN = 'AUTH_FORBIDDEN';
const UNAVAILABLE = 'AUTH_AUTHORIZER_UNAVAILABLE';

describe('A-57: a reviewer is independent of the case', { timeout: 60_000 }, () => {
  let handle: TestHandle | undefined;
  let app!: DiagnosisApplication;
  const safety = createStaticSafetyPolicy();
  const access = createStaticPropertyAccess();
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      db().transaction(work),
    );
  const compose = (withAccess = true): DiagnosisApplication =>
    createDiagnosisApplication({
      database: db(),
      outbox: testOutbox(),
      logger: createLogger({
        identity: {
          service_name: 'fixora-api',
          service_version: 'test',
          environment: 'development',
        },
        sink: createMemorySink(),
      }),
      telemetry: NOOP_TELEMETRY,
      governance: {
        settings: {
          maxEvidenceReturns: 1,
          maxWaitSeconds: null,
          approvedSafetyGuidance: [{ id: 'TEST_GUIDANCE', version: 1 }],
        },
        mediaLimits: null,
      },
      consent: createStaticMediaConsent(),
      safety,
      ...(withAccess ? { propertyAccess: access } : {}),
      audit: recordAuditEvent,
    });

  beforeAll(async () => {
    handle = await openTestDatabase(testing);
    app = compose();
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });
  beforeEach(() => {
    access.fail(undefined);
  });

  interface Review {
    readonly caseId: string;
    readonly reviewId: string;
    readonly version: number;
    /** Who asked for the case, and its home. */
    readonly userId: string;
    readonly propertyId: string;
  }

  /** A case that waits for a reviewer: refused by the safety check, or without a usable analysis. */
  async function requested(policy: typeof ALLOW | typeof DENY = ALLOW): Promise<Review> {
    safety.script(policy);
    const userId = newId();
    const propertyContext: PropertyContext = {
      propertyId: newId(),
      householdId: newId(),
      version: 1,
      scope: { geography: {} },
      archived: false,
      hasEquipment: () => Promise.resolve(true),
    };
    const created = await inTx((tx) =>
      app.commands
        .createDiagnosticCase(tx, { actor: user(userId), body: {}, propertyContext })
        .then(confirmed(tx)),
    );
    const caseId = created.data.diagnostic_case_id;
    const submitted = await inTx((tx) =>
      app.commands.submitDiagnosticCase(tx, {
        actor: user(userId),
        operationId: newId(),
        caseId,
        body: { expected_version: created.data.version },
        propertyContext,
      }),
    );
    const step = { actor: worker, caseId };
    const media = await inTx((tx) =>
      app.commands.startMediaProcessing(tx, {
        ...step,
        operationId: newId(),
        expectedVersion: submitted.data.version,
      }),
    );
    let last;
    if (policy === DENY) {
      last = await inTx((tx) =>
        app.commands.routeHeldCaseToReview(tx, {
          ...step,
          operationId: newId(),
          body: { expected_version: media.data.version },
        }),
      );
    } else {
      const analysing = await inTx((tx) =>
        app.commands.startAnalysis(tx, {
          ...step,
          operationId: newId(),
          expectedVersion: media.data.version,
        }),
      );
      last = await inTx((tx) =>
        app.commands.recordAIAnalysis(tx, {
          ...step,
          operationId: newId(),
          expectedVersion: analysing.data.version,
          analysis: { kind: 'failure', reason: 'TIMEOUT' },
        }),
      );
    }
    return {
      caseId,
      reviewId: String(last.data.review_id),
      version: last.data.version,
      userId,
      propertyId: propertyContext.propertyId,
    };
  }

  const start = (r: Review, actorId: string, operationId = newId(), application = app) =>
    inTx((tx) =>
      application.commands.startHumanReview(tx, {
        actor: user(actorId),
        operationId,
        reviewId: r.reviewId,
        body: { expected_version: r.version },
      }),
    );
  const command = (r: Review, actorId: string, body: Record<string, unknown> = {}) => ({
    actor: user(actorId),
    operationId: newId(),
    reviewId: r.reviewId,
    body: { expected_version: r.version, ...body },
  });
  const guidance = { guidance_id: 'TEST_GUIDANCE', guidance_version: 1 };
  /** Every command that decides a review. */
  const DECISIONS = {
    completeHumanReview: (r: Review, by: string, application = app) =>
      inTx((tx) =>
        application.commands.completeHumanReview(tx, command(r, by, { outcome: 'RESULT_READY' })),
      ),
    requestMoreEvidence: (r: Review, by: string, application = app) =>
      inTx((tx) => application.commands.requestMoreEvidence(tx, command(r, by))),
    closeWithSafetyGuidance: (r: Review, by: string, application = app) =>
      inTx((tx) => application.commands.closeWithSafetyGuidance(tx, command(r, by, guidance))),
    concludeHeldCaseWithResult: (r: Review, by: string, application = app) =>
      inTx((tx) =>
        application.commands.concludeHeldCaseWithResult(
          tx,
          command(r, by, { recommendation_code: 'TEST_RECOMMENDATION' }),
        ),
      ),
  } as const;
  const names = Object.keys(DECISIONS) as (keyof typeof DECISIONS)[];

  const code = async (work: Promise<unknown>): Promise<string> => {
    try {
      await work;
    } catch (error) {
      if (isAppError(error)) return error.code;
      throw error;
    }
    return 'not refused';
  };
  const reviewRow = async (r: Review) =>
    (
      await inTx((tx) =>
        tx.query<Record<string, unknown>>('SELECT * FROM diagnosis.human_reviews WHERE id = $1', [
          r.reviewId,
        ]),
      )
    ).rows[0];
  const snapshot = async (r: Review) => ({
    review: await reviewRow(r),
    case: (
      await inTx((tx) =>
        tx.query('SELECT * FROM diagnosis.diagnostic_cases WHERE id = $1', [r.caseId]),
      )
    ).rows,
    operations: (
      await inTx((tx) =>
        tx.query('SELECT * FROM diagnosis.case_operations WHERE diagnostic_case_id = $1', [
          r.caseId,
        ]),
      )
    ).rows,
    events: (await readOutboxEvents(db(), { aggregateId: r.caseId })).length,
  });
  const auditsOf = async (actorId: string, reviewId: string) =>
    (await readAuditEvents(db(), { actorId })).filter((row) => row.resource_id === reviewId);

  /** How a reviewer is no longer, or never was, independent of the case. */
  const PARTIES = [
    { party: 'who asked for the case', of: (r: Review) => Promise.resolve(r.userId) },
    {
      party: 'of the household of its home',
      of: (r: Review) => {
        const id = newId();
        access.give(id, newId());
        access.give(id, r.propertyId);
        return Promise.resolve(id);
      },
    },
  ] as const;

  /** A review under way whose named reviewer is not independent, as one from before this rule. */
  async function stuck(policy: typeof ALLOW | typeof DENY, of: (r: Review) => Promise<string>) {
    const waiting = await requested(policy);
    const first = newId();
    const started = await start(waiting, first);
    const named = await of(waiting);
    await inTx((tx) =>
      tx.query('UPDATE diagnosis.human_reviews SET reviewer_user_id = $2 WHERE id = $1', [
        waiting.reviewId,
        named,
      ]),
    );
    return { ...waiting, version: started.data.case_version, named };
  }

  describe.each(PARTIES)('a reviewer $party', ({ of }) => {
    test('cannot start the review, and nothing is written; another reviewer can', async () => {
      const r = await requested();
      const by = await of(r);
      const before = await snapshot(r);
      expect(await code(start(r, by))).toBe(FORBIDDEN);
      expect(await snapshot(r)).toEqual(before);
      expect(await auditsOf(by, r.reviewId)).toEqual([]);
      const other = newId();
      expect((await start(r, other)).data.status).toBe('IN_PROGRESS');
      expect((await reviewRow(r))?.reviewer_user_id).toBe(other);
    });

    test.each(names)('cannot decide it with %s although the review names them', async (name) => {
      const r = await stuck(name === 'completeHumanReview' ? ALLOW : DENY, of);
      const before = await snapshot(r);
      expect(await code(DECISIONS[name](r, r.named))).toBe(FORBIDDEN);
      expect(await snapshot(r)).toEqual(before);
    });

    test('is replaced by an independent one, who then decides; both are in the audit', async () => {
      const r = await stuck(ALLOW, of);
      const before = await snapshot(r);
      const next = newId();
      const taken = await start(r, next);
      expect(taken.data).toMatchObject({ status: 'IN_PROGRESS', case_version: r.version + 1 });
      const after = await snapshot(r);
      expect(after.review).toMatchObject({
        ...before.review,
        reviewer_user_id: next,
        version: Number(before.review?.version) + 1,
        updated_at: expect.any(Date) as Date,
      });
      expect(after.events).toBe(before.events);
      const [audit, ...more] = await auditsOf(next, r.reviewId);
      expect(more).toEqual([]);
      expect(audit).toMatchObject({
        action: 'diagnostic-review.take-over',
        reason: 'REVIEWER_NOT_INDEPENDENT',
        before_summary: { reviewer_user_id: r.named },
        after_summary: { reviewer_user_id: next, status: 'IN_PROGRESS' },
      });
      const now = { ...r, version: taken.data.case_version };
      expect((await DECISIONS.completeHumanReview(now, next)).data.status).toBe('COMPLETED');
    });

    test('never keeps a refused case open: an independent reviewer takes over and closes it', async () => {
      const r = await stuck(DENY, of);
      const next = newId();
      expect(await code(DECISIONS.closeWithSafetyGuidance(r, next))).toBe(
        'DIAGNOSIS_ACTOR_NOT_PERMITTED',
      );
      const taken = await start(r, next);
      const closed = await DECISIONS.closeWithSafetyGuidance(
        { ...r, version: taken.data.case_version },
        next,
      );
      expect(closed.data.status).toBe('CLOSED');
    });
  });

  test('a review is not taken from an independent reviewer, nor started twice by the same one', async () => {
    const r = await requested();
    const named = newId();
    const started = await start(r, named);
    const now = { ...r, version: started.data.case_version };
    const before = await snapshot(r);
    for (const by of [newId(), named]) {
      expect(await code(start(now, by))).toBe('DIAGNOSIS_INVALID_STATE_TRANSITION');
    }
    expect(await snapshot(r)).toEqual(before);
  });

  test('a repeated take-over is answered, not applied twice; a second person at an old version is refused', async () => {
    const r = await stuck(ALLOW, PARTIES[0].of);
    const next = newId();
    const operationId = newId();
    const first = await start(r, next, operationId);
    const before = await snapshot(r);
    expect((await start(r, next, operationId)).data).toEqual(first.data);
    expect(await code(start(r, newId()))).toBe('VERSION_CONFLICT');
    expect(await snapshot(r)).toEqual(before);
    expect(await auditsOf(next, r.reviewId)).toHaveLength(1);
  });

  test('two reviewers take over at the same moment: exactly one is named', async () => {
    const r = await stuck(ALLOW, PARTIES[1].of);
    const people = [newId(), newId()];
    const answers = await Promise.all(people.map((id) => code(start(r, id))));
    expect(answers.filter((a) => a === 'not refused')).toHaveLength(1);
    const winner = people[answers.indexOf('not refused')];
    expect((await reviewRow(r))?.reviewer_user_id).toBe(winner);
  });

  test.each<readonly [string, () => DiagnosisApplication, () => void]>([
    [
      'the read fails',
      () => app,
      () => {
        access.fail(new Error('source down'));
      },
    ],
    ['no source is composed', () => compose(false), () => undefined],
  ])(
    '%s: nobody starts, takes over or decides, the safety close aside; it works again afterwards',
    async (_name, application, breakIt) => {
      const waiting = await requested();
      const named = newId();
      const fresh = await requested(DENY);
      const under = { ...fresh, version: (await start(fresh, named)).data.case_version };
      const party = await stuck(ALLOW, PARTIES[0].of);
      const before = [await snapshot(waiting), await snapshot(under), await snapshot(party)];
      breakIt();
      expect(await code(start(waiting, newId(), newId(), application()))).toBe(UNAVAILABLE);
      expect(await code(start(party, newId(), newId(), application()))).toBe(UNAVAILABLE);
      for (const name of names.filter((n) => n !== 'closeWithSafetyGuidance')) {
        expect(await code(DECISIONS[name](under, named, application())), name).toBe(UNAVAILABLE);
      }
      expect([await snapshot(waiting), await snapshot(under), await snapshot(party)]).toEqual(
        before,
      );
      access.fail(undefined);
      expect((await start(waiting, newId())).data.status).toBe('IN_PROGRESS');
    },
  );

  const closeAudit = async (actorId: string, r: Review) => {
    const rows = (await auditsOf(actorId, r.reviewId)).filter(
      (row) => row.action === 'diagnostic-review.close-with-safety-guidance',
    );
    expect(rows).toHaveLength(1);
    return rows[0];
  };
  const underReview = async (named: string): Promise<Review> => {
    const r = await requested(DENY);
    return { ...r, version: (await start(r, named)).data.case_version };
  };

  test.each<readonly [string, () => DiagnosisApplication, () => void]>([
    [
      'the read fails',
      () => app,
      () => {
        access.fail(new Error('source down'));
      },
    ],
    ['no source is composed', () => compose(false), () => undefined],
  ])(
    '%s: the safety close goes on, says so in its audit row, and gives no result',
    async (_name, application, breakIt) => {
      const named = newId();
      const r = await underReview(named);
      breakIt();
      const closed = await DECISIONS.closeWithSafetyGuidance(r, named, application());
      expect(closed.data.status).toBe('CLOSED');
      expect(await closeAudit(named, r)).toMatchObject({ reason: 'INDEPENDENCE_NOT_CHECKED' });
      // it only makes the case more careful: nothing to read as a result, nothing to book, the stop
      expect(await code(app.queries.getPreliminaryResult(r.caseId))).toBe(
        'DIAGNOSIS_RESULT_NOT_READY',
      );
      expect((await app.queries.getAnalysisStatus(r.caseId)).step).toBe('STOPPED');
      expect(
        await createDiagnosisBookingReader({ database: db() }).bookingFacts(r.caseId, r.propertyId),
      ).toMatchObject({
        tradeCode: null,
      });
    },
  );

  test('while the check cannot be made, only the named reviewer closes, and never the person who asked', async () => {
    const r = await underReview(newId());
    const own = await stuck(DENY, PARTIES[0].of);
    const before = [await snapshot(r), await snapshot(own)];
    access.fail(new Error('source down'));
    expect(await code(DECISIONS.closeWithSafetyGuidance(r, newId()))).toBe(
      'DIAGNOSIS_ACTOR_NOT_PERMITTED',
    );
    // who asked for the case is known here without the source
    expect(await code(DECISIONS.closeWithSafetyGuidance(own, own.named))).toBe(FORBIDDEN);
    expect([await snapshot(r), await snapshot(own)]).toEqual(before);
  });

  test('the same close sent again after recovery is answered, not applied twice; a checked close carries no note', async () => {
    const named = newId();
    const r = await underReview(named);
    const input = command(r, named, guidance);
    const send = () => inTx((tx) => app.commands.closeWithSafetyGuidance(tx, input));
    access.fail(new Error('source down'));
    const first = await send();
    const before = await snapshot(r);
    access.fail(undefined);
    expect((await send()).data).toEqual(first.data);
    expect(await snapshot(r)).toEqual(before);
    expect(await closeAudit(named, r)).toMatchObject({ reason: 'INDEPENDENCE_NOT_CHECKED' });

    const checked = await underReview(named);
    await DECISIONS.closeWithSafetyGuidance(checked, named);
    expect((await closeAudit(named, checked))?.reason).toBeNull();
  });
});
