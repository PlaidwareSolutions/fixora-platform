import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  DENY_CHECK,
  type DiagnosisActors,
  UNRESOLVED_POLICY,
  addProcessedMedia,
  mediaProcessingCase,
  setUpDiagnosisActors,
} from './test-support/diagnosis-actors.js';
import { type IdentityApi, startIdentityApi } from './test-support/identity-api.js';

/**
 * FIX-OPSW-005 AC-18, the "not approved" refusals over HTTP (G-OPSW-015-2). The reviewer's requests
 * go through the real pipeline, PostgreSQL and the real `Authorizer` with the Diagnosis application
 * composed as Production composes it (`release: true`), where the approved lists are in force. The
 * lists and texts are test values; `test-support/not-deployed.test.ts` proves that no deployed API
 * can be composed this way.
 */
const M = '/api/v1/manage';
/** On the test composition's list of approved codes. */
const LISTED = 'RECOMMENDATION_CODE_FOR_TESTS';

describe('FIX-OPSW-005 AC-18: what the approved lists refuse, over HTTP', () => {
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

  beforeAll(async () => {
    api = await startIdentityApi({ diagnosisRelease: true });
    fixtures = await setUpDiagnosisActors(a());
  });
  afterAll(async () => {
    await api?.close();
  });

  const post = (operationId: string, path: string, body: Record<string, unknown>) => {
    const principal = f().actors.reviewer.principal;
    if (principal === undefined) throw new Error('no reviewer');
    return a().call({ operationId, method: 'POST', path: `${M}/${path}`, principal, body });
  };

  /** A held case with a usable upload, routed and started by the reviewer. */
  async function started(policy: Parameters<typeof mediaProcessingCase>[2]) {
    const held = await mediaProcessingCase(a(), f(), policy);
    await addProcessedMedia(a(), held.caseId);
    const routed = await post(
      'routeHeldCaseToReview',
      `diagnostics/${held.caseId}/route-to-review`,
      { expected_version: held.version },
    );
    expect(routed.status).toBe(200);
    const reviewId = String(routed.data.review_id);
    const begun = await post('startHumanReview', `diagnostic-reviews/${reviewId}/start`, {
      expected_version: routed.data.version,
    });
    expect(begun.status).toBe(200);
    return { caseId: held.caseId, reviewId, version: Number(begun.data.case_version) };
  }
  type Started = Awaited<ReturnType<typeof started>>;

  const conclude = (c: Started, body: Record<string, unknown>) =>
    post('concludeHeldCaseWithResult', `diagnostic-reviews/${c.reviewId}/conclude-with-result`, {
      expected_version: c.version,
      ...body,
    });
  const close = (c: Started, guidance_id: string, guidance_version = 1) =>
    post('closeWithSafetyGuidance', `diagnostic-reviews/${c.reviewId}/close-with-safety-guidance`, {
      expected_version: c.version,
      guidance_id,
      guidance_version,
    });
  /** Everything an ending would have written. */
  const written = (c: Started) =>
    a().admin.rows(
      `SELECT c.status, c.version, r.status AS review_status, r.version AS review_version, r.outcome,
              (SELECT count(*)::int FROM diagnosis.recommendations x WHERE x.diagnostic_case_id = c.id) AS results,
              (SELECT count(*)::int FROM platform.audit_events e WHERE e.resource_id IN (c.id::text, r.id::text)) AS audits
         FROM diagnosis.diagnostic_cases c
         JOIN diagnosis.human_reviews r ON r.diagnostic_case_id = c.id
        WHERE r.id = $1`,
      [c.reviewId],
    );

  test('a recommendation code that is not on the approved list is refused and nothing is written', async () => {
    const c = await started(UNRESOLVED_POLICY());
    const before = await written(c);
    expect(before).toHaveLength(1);
    const refused = await conclude(c, { recommendation_code: 'NOT_ON_ANY_LIST' });
    expect([refused.status, refused.code]).toEqual([
      422,
      'DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED',
    ]);
    expect(await written(c)).toEqual(before);
  });

  test('scope text is refused beside an approved code, and the code alone is then accepted', async () => {
    const c = await started(UNRESOLVED_POLICY());
    const before = await written(c);
    for (const scope_content of [{ summary: 'inspect the blower' }, {}]) {
      const refused = await conclude(c, { recommendation_code: LISTED, scope_content });
      expect([refused.status, refused.code], JSON.stringify(scope_content)).toEqual([
        422,
        'DIAGNOSIS_SCOPE_TEXT_NOT_APPROVED',
      ]);
    }
    expect(await written(c)).toEqual(before);
    const done = await conclude(c, { recommendation_code: LISTED });
    expect([done.status, done.data.status]).toEqual([200, 'CUSTOMER_DECISION']);
  });

  test('a guidance reference, or a version of one, that is not on the approved list closes nothing', async () => {
    const c = await started(DENY_CHECK);
    const before = await written(c);
    for (const [id, version] of [
      ['NOT_APPROVED', 1],
      ['TEST_GUIDANCE', 2],
    ] as const) {
      const refused = await close(c, id, version);
      expect([refused.status, refused.code], `${id} ${String(version)}`).toEqual([
        422,
        'DIAGNOSIS_SAFETY_GUIDANCE_NOT_APPROVED',
      ]);
    }
    expect(await written(c)).toEqual(before);
    const closed = await close(c, 'TEST_GUIDANCE');
    expect([closed.status, closed.data.status]).toEqual([200, 'CLOSED']);
  });
});
