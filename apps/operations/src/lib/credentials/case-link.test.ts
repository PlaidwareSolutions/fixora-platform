import { describe, expect, it } from 'vitest';

import { openReviewCase, reviewCaseBody } from './case-link';
import { TECHNICIAN_ID } from './fixtures';
import { ok, problem, recordedDeps } from './test-recorded';

const CASE = '00000a01-0000-4000-8000-000000000000';

describe('the credential case link (FIX-OPSW-007 Part 2, P2-7)', () => {
  it('opens a CREDENTIAL case about the technician or the company by reference, and nothing else', async () => {
    expect(reviewCaseBody('CONTRACTOR', TECHNICIAN_ID)).toEqual({
      case_kind: 'CREDENTIAL',
      subject_type: 'CONTRACTOR',
      subject_id: TECHNICIAN_ID,
    });
    const { deps, seen } = await recordedDeps([ok({ case: { id: CASE } }, 201)]);
    const answer = await openReviewCase(deps, 's', 'TECHNICIAN', TECHNICIAN_ID);
    expect(answer).toEqual({ ok: true, data: { how: 'opened', caseId: CASE }, replayed: false });
    expect(seen[0]?.body).toEqual({
      case_kind: 'CREDENTIAL',
      subject_type: 'TECHNICIAN',
      subject_id: TECHNICIAN_ID,
    });
  });

  it('a duplicate that names its case is the link, not an error; one that names none stays a refusal', async () => {
    const { deps, seen } = await recordedDeps([
      problem(409, 'OPERATIONS_CASE_DUPLICATE', { case_id: CASE }),
      problem(409, 'OPERATIONS_CASE_DUPLICATE', { case_id: 'not an id' }),
    ]);
    expect(await openReviewCase(deps, 's', 'TECHNICIAN', TECHNICIAN_ID)).toEqual({
      ok: true,
      data: { how: 'existing', caseId: CASE },
      replayed: false,
    });
    const second = await openReviewCase(deps, 's', 'TECHNICIAN', TECHNICIAN_ID);
    expect(second.ok ? 'ok' : second.refusal.id).toBe('case_not_opened');
    // the first was answered, so the second is a submission of its own
    expect(seen[1]?.headers['idempotency-key']).not.toBe(seen[0]?.headers['idempotency-key']);
  });

  it('a success without a usable case is no link', async () => {
    const { deps } = await recordedDeps([ok({ case: {} }, 201)]);
    const answer = await openReviewCase(deps, 's', 'TECHNICIAN', TECHNICIAN_ID);
    expect(answer.ok ? 'ok' : answer.refusal.id).toBe('case_not_opened');
  });
});
