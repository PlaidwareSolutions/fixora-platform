import { advanceCase, scriptSafety } from './control.js';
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

export async function sentCase(
  principal: TestPrincipal,
  policy: 'unresolved' | 'allow' | 'deny' = 'unresolved',
): Promise<string> {
  await scriptSafety(policy);
  const householdId = await createHouseholdFor(principal);
  const propertyId = await createPropertyFor(principal, householdId);
  const made = await api<CaseData>(principal, 'POST', '/diagnostics', { property_id: propertyId });
  const caseId = made.body.data?.diagnostic_case_id;
  if (made.status !== 201 || caseId === undefined) throw new Error('create case failed');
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
