import { advanceCase, scriptSafety } from './control.js';
import { CONTROL_ORIGIN } from './ports.js';
import type { TestPrincipal } from './control.js';
import { api, createHouseholdFor, createPropertyFor } from './home-fixtures.js';

/**
 * Case flow helpers shared by the Wave 2 result specs (FIX-HO-007): a case sent under a scripted
 * safety policy, and a reviewer's steps through the real public routes with a platform admin. Every
 * state change goes through the real application commands; nothing is written to a table.
 */
export const GUIDANCE = { guidance_id: 'TEST_GUIDANCE', guidance_version: 1 };

interface CaseData {
  readonly diagnostic_case_id: string;
  readonly version: number;
}
export interface ReviewData {
  readonly review_id: string;
  readonly diagnostic_case_id: string;
  readonly case_version: number;
}

/** FIX-SVC-008 Part B: an existing property of the principal, and the equipment item the case names. */
export interface CaseOn {
  readonly propertyId: string;
  readonly equipmentId: string;
}

/**
 * The safety questions of the server's set, answered by a household in no danger: a statement is
 * confirmed, a question gets a no. A case without them needs a person whatever the policy says
 * (G-HO-004-1).
 */
export async function answerSafetyQuestions(
  principal: TestPrincipal,
  caseId: string,
): Promise<void> {
  const set = await api<{ questions: { question_key: string; section: string }[] }>(
    principal,
    'GET',
    `/diagnostics/${caseId}/intake-questions`,
  );
  for (const question of set.body.data?.questions.filter((q) => q.section === 'safety') ?? []) {
    const now = await api<CaseData>(principal, 'GET', `/diagnostics/${caseId}`);
    const done = await api(principal, 'POST', `/diagnostics/${caseId}/intake-answers`, {
      expected_version: now.body.data?.version,
      question_key: question.question_key,
      answer: question.question_key.includes('understood_'),
    });
    if (done.status !== 200) throw new Error(`answer answered ${String(done.status)}`);
  }
}

export async function sentCase(
  principal: TestPrincipal,
  policy: 'unresolved' | 'allow' | 'deny' = 'unresolved',
  on?: CaseOn,
): Promise<string> {
  await scriptSafety(policy);
  const propertyId =
    on?.propertyId ?? (await createPropertyFor(principal, await createHouseholdFor(principal)));
  const made = await api<CaseData>(principal, 'POST', '/diagnostics', {
    property_id: propertyId,
    ...(on === undefined ? {} : { equipment_id: on.equipmentId }),
  });
  const caseId = made.body.data?.diagnostic_case_id;
  if (made.status !== 201 || caseId === undefined) throw new Error('create case failed');
  await answerSafetyQuestions(principal, caseId);
  const read = await api<CaseData>(principal, 'GET', `/diagnostics/${caseId}`);
  const sent = await api(principal, 'POST', `/diagnostics/${caseId}/submit`, {
    expected_version: read.body.data?.version,
  });
  if (sent.status !== 202) throw new Error(`submit answered ${String(sent.status)}`);
  return caseId;
}

export async function startReview(reviewer: TestPrincipal, caseId: string): Promise<ReviewData> {
  const queue = await api<{ reviews: ReviewData[] }>(reviewer, 'GET', '/manage/diagnostic-reviews');
  const found = queue.body.data?.reviews.find((r) => r.diagnostic_case_id === caseId);
  if (found === undefined) throw new Error('the case has no review in the queue');
  const done = await api<{ case_version: number }>(
    reviewer,
    'POST',
    `/manage/diagnostic-reviews/${found.review_id}/start`,
    { expected_version: found.case_version },
  );
  if (done.status !== 200) throw new Error(`start review answered ${String(done.status)}`);
  return { ...found, case_version: done.body.data?.case_version ?? found.case_version };
}

export async function finishReview(
  reviewer: TestPrincipal,
  review: ReviewData,
  how: { outcome: string } | { close: true },
): Promise<void> {
  const done =
    'close' in how
      ? await api(
          reviewer,
          'POST',
          `/manage/diagnostic-reviews/${review.review_id}/close-with-safety-guidance`,
          { expected_version: review.case_version, ...GUIDANCE },
        )
      : await api(reviewer, 'POST', `/manage/diagnostic-reviews/${review.review_id}/complete`, {
          expected_version: review.case_version,
          outcome: how.outcome,
        });
  if (done.status !== 200) throw new Error(`finish review answered ${String(done.status)}`);
}

/** An allowed case that an AI failure sent to a reviewer: the way to a reviewer's result. */
export async function allowedInReview(
  principal: TestPrincipal,
  reviewer: TestPrincipal,
): Promise<{ caseId: string; review: ReviewData }> {
  const caseId = await sentCase(principal, 'allow');
  await advanceCase(caseId, 'processing');
  await advanceCase(caseId, 'analyse');
  await advanceCase(caseId, 'analysis-failed');
  return { caseId, review: await startReview(reviewer, caseId) };
}

/** A case whose result the household can read: reviewed to `RESULT_READY` and published. */
export async function readyCase(
  principal: TestPrincipal,
  reviewer: TestPrincipal,
): Promise<string> {
  const { caseId, review } = await allowedInReview(principal, reviewer);
  await finishReview(reviewer, review, { outcome: 'RESULT_READY' });
  await advanceCase(caseId, 'publish');
  return caseId;
}

/**
 * FIX-FUL-006: a case a reviewer concluded with a result through the REAL staff routes (route to
 * review, start, conclude with result), naming `tradeCode` when given (FIX-DIAG-010). The one named
 * stand-in is the control server's processed upload row (the media pipeline is not on the local
 * stack: FIX-VS-002 Part 1 precedent). The case is held for a person (no safety policy).
 */
export async function concludedCase(
  principal: TestPrincipal,
  reviewer: TestPrincipal,
  tradeCode?: string,
  on?: CaseOn,
): Promise<string> {
  const caseId = await sentCase(principal, 'unresolved', on);
  await advanceCase(caseId, 'processing');
  const media = await fetch(`${CONTROL_ORIGIN}/diagnosis/processed-media`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ case_id: caseId }),
  });
  if (media.status !== 201) throw new Error(`processed media answered ${String(media.status)}`);
  const read = await api<CaseData>(principal, 'GET', `/diagnostics/${caseId}`);
  const routed = await api<{ review_id: string; version: number }>(
    reviewer,
    'POST',
    `/manage/diagnostics/${caseId}/route-to-review`,
    { expected_version: read.body.data?.version },
  );
  if (routed.status !== 200) throw new Error(`route to review answered ${String(routed.status)}`);
  const reviewId = routed.body.data?.review_id ?? '';
  const started = await api<{ case_version: number }>(
    reviewer,
    'POST',
    `/manage/diagnostic-reviews/${reviewId}/start`,
    { expected_version: routed.body.data?.version },
  );
  if (started.status !== 200) throw new Error(`start review answered ${String(started.status)}`);
  const done = await api(
    reviewer,
    'POST',
    `/manage/diagnostic-reviews/${reviewId}/conclude-with-result`,
    {
      expected_version: started.body.data?.case_version,
      recommendation_code: 'TEST_RECOMMENDATION',
      ...(tradeCode === undefined ? {} : { trade_code: tradeCode }),
    },
  );
  if (done.status !== 200) throw new Error(`conclude answered ${String(done.status)}`);
  return caseId;
}
