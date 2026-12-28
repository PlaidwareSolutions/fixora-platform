import type { HumanReviewQueueEntry } from '@fixora/api-client';

/** Test support: a queue entry as the server returns it, with the fields a test cares about changed. */
export const ME = '11111111-1111-4111-8111-111111111111';
export const OTHER = '22222222-2222-4222-8222-222222222222';
export const REVIEW_ID = '33333333-3333-4333-8333-333333333333';
export const CASE_ID = '44444444-4444-4444-8444-444444444444';

export function entry(overrides: Partial<HumanReviewQueueEntry> = {}): HumanReviewQueueEntry {
  return {
    review_id: REVIEW_ID,
    diagnostic_case_id: CASE_ID,
    status: 'IN_PROGRESS',
    outcome: null,
    version: 2,
    case_version: 7,
    requested_at: '2026-11-06T10:00:00.000Z',
    hold_reasons: [],
    usable_media_count: 1,
    uploads_in_progress_count: 0,
    reviewer_user_id: ME,
    safety_escalation_recorded: false,
    evidence_returns_used: 0,
    safety_answer_attention: null,
    ...overrides,
  };
}
