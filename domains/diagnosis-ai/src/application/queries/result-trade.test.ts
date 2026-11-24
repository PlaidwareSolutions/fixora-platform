import { describe, expect, test } from 'vitest';

import type { Recommendation } from '../../domain/aggregates/model.js';
import { resultTradeCode, toResultEntry } from './dto.js';

/**
 * FIX-DIAG-010 (A-52, plan D-7, D-10): the one rule for the bookable trade of a published result,
 * shared by the household's result read and the booking read.
 */
const recommendation = (overrides: Partial<Recommendation>): Recommendation => ({
  id: '00000000-0000-4000-8000-000000000001',
  diagnosticCaseId: '00000000-0000-4000-8000-000000000002',
  aiAnalysisId: null,
  humanReviewId: '00000000-0000-4000-8000-000000000003',
  recommendationCode: 'TEST_CODE',
  sourceType: 'HUMAN_REVIEWED',
  confidence: null,
  recordedAt: new Date('2026-11-24T12:00:00Z'),
  tradeCode: 'HVAC',
  ...overrides,
});

describe('resultTradeCode', () => {
  test("a person's result gives its trade; none, or no result, gives null", () => {
    expect(resultTradeCode([recommendation({})])).toBe('HVAC');
    expect(resultTradeCode([recommendation({ tradeCode: null })])).toBeNull();
    expect(resultTradeCode([])).toBeNull();
  });

  test('the latest recommendation decides', () => {
    expect(
      resultTradeCode([
        recommendation({ tradeCode: 'PLUMBING' }),
        recommendation({ tradeCode: 'ELECTRICAL' }),
      ]),
    ).toBe('ELECTRICAL');
  });

  test('an AI result never names a bookable trade, even if one were stored', () => {
    expect(
      resultTradeCode([
        recommendation({ sourceType: 'AI_INFERRED', aiAnalysisId: 'x', humanReviewId: null }),
      ]),
    ).toBeNull();
  });

  test('the staff read-back carries identifiers and codes only', () => {
    expect(toResultEntry(recommendation({}))).toEqual({
      recommendation_id: '00000000-0000-4000-8000-000000000001',
      recommendation_code: 'TEST_CODE',
      source_type: 'HUMAN_REVIEWED',
      human_review_id: '00000000-0000-4000-8000-000000000003',
      trade_code: 'HVAC',
      recorded_at: '2026-11-24T12:00:00.000Z',
    });
  });
});
