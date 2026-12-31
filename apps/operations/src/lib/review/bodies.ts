import type {
  CloseWithSafetyGuidanceRequest,
  CompleteHumanReviewRequest,
  ConcludeHeldCaseRequest,
  ReviewVersionRequest,
} from '@fixora/api-client';

/**
 * The request bodies of the reviewer commands (FIX-OPSW-005 D6, D11). Each is exactly the contract's
 * shape: the case version the reviewer read, and only the fields the reviewer filled. The guidance
 * is a reference (id and version), never text. The client filters no text: a figure or a
 * do-it-yourself outcome is the server's refusal (D12).
 */

export const CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
/** What a code field says when `CODE_PATTERN` does not take what is typed. */
export const CODE_RULE =
  'Use capital letters, digits and underscores, starting with a letter, at most 64.';
export const MAX_NOTE_LENGTH = 4000;
/** The reviewer's own answer "no trade fits". Lower case, so it can never be a trade's code. */
export const NO_TRADE = 'none';

export const versionBody = (expectedVersion: number): ReviewVersionRequest => ({
  expected_version: expectedVersion,
});

export function completeBody(
  expectedVersion: number,
  outcome: 'RESULT_READY' | 'MORE_EVIDENCE_REQUIRED',
  notes: string,
): CompleteHumanReviewRequest {
  return {
    expected_version: expectedVersion,
    outcome,
    ...(notes === '' ? {} : { notes }),
  };
}

export function closeBody(
  expectedVersion: number,
  guidanceId: string,
  guidanceVersion: number,
): CloseWithSafetyGuidanceRequest {
  return {
    expected_version: expectedVersion,
    guidance_id: guidanceId,
    guidance_version: guidanceVersion,
  };
}

export function concludeBody(
  expectedVersion: number,
  recommendationCode: string,
  trade: string,
  scopeSummary: string,
  notes: string,
): ConcludeHeldCaseRequest {
  return {
    expected_version: expectedVersion,
    recommendation_code: recommendationCode,
    ...(trade === NO_TRADE ? {} : { trade_code: trade }),
    ...(scopeSummary === '' ? {} : { scope_content: { summary: scopeSummary } }),
    ...(notes === '' ? {} : { notes }),
  };
}

/** The shape checks of the forms (what the contract's schema already requires); the rest is the server's. */
export function guidanceVersionOf(text: string): number | undefined {
  return /^\d{1,9}$/.test(text) ? Number(text) : undefined;
}
