import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  DENY_CHECK,
  type DiagnosisActors,
  UNRESOLVED_POLICY,
  addProcessedMedia,
  assignReviewer,
  mediaProcessingCase,
  setUpDiagnosisActors,
} from './test-support/diagnosis-actors.js';
import {
  type IdentityApi,
  type Principal,
  activeUser,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * Amendment A-57 over HTTP, with the real `Authorizer`, PostgreSQL and the production adapter over
 * Customer & Identity: the household of the case's home is the real one. The review permission is
 * held by everyone who acts here, so a refusal is the independence rule and not a missing role.
 */
const M = '/api/v1/manage';

describe('A-57: a reviewer is independent of the case, over HTTP', { timeout: 60_000 }, () => {
  let api: IdentityApi | undefined;
  let fixtures: DiagnosisActors | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const f = (): DiagnosisActors => {
    if (fixtures === undefined) throw new Error('fixtures not set up');
    return fixtures;
  };
  const who = (kind: 'owner' | 'member' | 'reviewer'): Principal => {
    const { principal } = f().actors[kind];
    if (principal === undefined) throw new Error(`no ${kind}`);
    return principal;
  };

  beforeAll(async () => {
    api = await startIdentityApi({});
    fixtures = await setUpDiagnosisActors(a());
    for (const kind of ['owner', 'member'] as const) {
      await assignReviewer(a(), String(f().actors[kind].userId));
    }
  });
  afterAll(async () => {
    await api?.close();
  });

  const post = (operationId: string, path: string, principal: Principal, body: object) =>
    a().call({ operationId, method: 'POST', path: `${M}/${path}`, principal, body });
  const start = (reviewId: string, principal: Principal, version: number) =>
    post('startHumanReview', `diagnostic-reviews/${reviewId}/start`, principal, {
      expected_version: version,
    });
  const rows = async (caseId: string, reviewId: string) => ({
    case: await a().admin.rows('SELECT * FROM diagnosis.diagnostic_cases WHERE id = $1', [caseId]),
    review: await a().admin.rows('SELECT * FROM diagnosis.human_reviews WHERE id = $1', [reviewId]),
    audits: await a().admin.rows('SELECT * FROM platform.audit_events WHERE resource_id = $1', [
      reviewId,
    ]),
  });

  async function waiting(policy: Parameters<typeof mediaProcessingCase>[2]) {
    const held = await mediaProcessingCase(a(), f(), policy);
    await addProcessedMedia(a(), held.caseId);
    const routed = await post(
      'routeHeldCaseToReview',
      `diagnostics/${held.caseId}/route-to-review`,
      who('reviewer'),
      { expected_version: held.version },
    );
    expect(routed.status).toBe(200);
    return {
      caseId: held.caseId,
      reviewId: String(routed.data.review_id),
      version: Number(routed.data.version),
    };
  }

  test('the person who asked and a member of the household cannot start; another reviewer can', async () => {
    const r = await waiting(UNRESOLVED_POLICY());
    const before = await rows(r.caseId, r.reviewId);
    for (const kind of ['owner', 'member'] as const) {
      const refused = await start(r.reviewId, who(kind), r.version);
      expect([refused.status, refused.code], kind).toEqual([403, 'AUTH_FORBIDDEN']);
    }
    expect(await rows(r.caseId, r.reviewId)).toEqual(before);
    expect((await start(r.reviewId, who('reviewer'), r.version)).status).toBe(200);
  });

  test('a named reviewer who joins the household cannot close or conclude; another takes over and closes', async () => {
    for (const policy of [DENY_CHECK, UNRESOLVED_POLICY()]) {
      const r = await waiting(policy);
      const named = await activeUser(a());
      await assignReviewer(a(), named.userId);
      const started = await start(r.reviewId, named.principal, r.version);
      expect(started.status).toBe(200);
      const version = Number(started.data.case_version);

      // not theirs to take while the named reviewer is independent
      const early = await start(r.reviewId, who('reviewer'), version);
      expect(early.code).toBe('DIAGNOSIS_INVALID_STATE_TRANSITION');

      await a().admin.rows(
        `INSERT INTO identity.household_members (household_id, user_id, household_role)
         VALUES ($1, $2, 'member') RETURNING id`,
        [f().householdId, named.userId],
      );
      const before = await rows(r.caseId, r.reviewId);
      const path = `diagnostic-reviews/${r.reviewId}`;
      const close = (principal: Principal, at: number) =>
        post('closeWithSafetyGuidance', `${path}/close-with-safety-guidance`, principal, {
          expected_version: at,
          guidance_id: 'TEST_GUIDANCE',
          guidance_version: 1,
        });
      const answers = [
        await close(named.principal, version),
        await post('concludeHeldCaseWithResult', `${path}/conclude-with-result`, named.principal, {
          expected_version: version,
          recommendation_code: 'TEST_RECOMMENDATION',
        }),
        await post('completeHumanReview', `${path}/complete`, named.principal, {
          expected_version: version,
          outcome: 'MORE_EVIDENCE_REQUIRED',
        }),
        await start(r.reviewId, who('member'), version),
      ];
      expect(answers.map((x) => [x.status, x.code])).toEqual(
        answers.map(() => [403, 'AUTH_FORBIDDEN']),
      );
      expect(await rows(r.caseId, r.reviewId)).toEqual(before);

      const taken = await start(r.reviewId, who('reviewer'), version);
      expect([taken.status, taken.data.status]).toEqual([200, 'IN_PROGRESS']);
      const audits = await a().admin.rows<Record<string, unknown>>(
        `SELECT actor_id, reason, before_summary->>'reviewer_user_id' AS named,
                after_summary->>'reviewer_user_id' AS next
           FROM platform.audit_events WHERE resource_id = $1 AND action = $2`,
        [r.reviewId, 'diagnostic-review.take-over'],
      );
      const next = f().actors.reviewer.userId;
      expect(audits).toEqual([
        { actor_id: next, reason: 'REVIEWER_NOT_INDEPENDENT', named: named.userId, next },
      ]);
      const closed = await close(who('reviewer'), Number(taken.data.case_version));
      expect([closed.status, closed.data.status]).toEqual([200, 'CLOSED']);
    }
  });
});
