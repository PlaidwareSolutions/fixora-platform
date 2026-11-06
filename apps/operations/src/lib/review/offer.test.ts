import { describe, expect, it } from 'vitest';

import { ME, OTHER, entry } from './fixtures';
import { reviewOffer } from './offer';

/**
 * What a reviewer is offered (FIX-OPSW-005 D3; AC-05 to AC-08). The offering reads only the server's
 * closed fields. Founder decisions: a real deny, an absent check and an escalation end only in a
 * safety close; a held-for-person case may be concluded or sent back; a written result needs a usable
 * upload and none arriving; only the named reviewer acts.
 */
const HELD = ['NO_ACTIVE_SAFETY_POLICY', 'SAFETY_POLICY_REVIEW_REQUIRED'] as const;

describe('reviewOffer: a review nobody started', () => {
  it('offers start and nothing else, whatever the hold', () => {
    for (const hold_reasons of [
      [],
      ['SAFETY_CHECK_REFUSED'],
      [...HELD],
      ['MEDIA_FAILED'],
    ] as const) {
      expect(
        reviewOffer(
          entry({ status: 'REQUESTED', reviewer_user_id: null, hold_reasons: [...hold_reasons] }),
          ME,
        ),
      ).toEqual({ kind: 'start' });
    }
  });
});

describe('reviewOffer: only the named reviewer acts (AC-08)', () => {
  it('is read only for another reviewer, in every kind of case', () => {
    for (const overrides of [
      {},
      { hold_reasons: ['SAFETY_CHECK_REFUSED' as const] },
      { hold_reasons: ['NO_ACTIVE_SAFETY_POLICY' as const] },
      { safety_escalation_recorded: true },
    ]) {
      expect(reviewOffer(entry({ ...overrides, reviewer_user_id: OTHER }), ME)).toEqual({
        kind: 'read_only',
        why: 'another_reviewer',
      });
    }
  });

  it('is read only when the signed-in user is not known, or the reviewer is not recorded', () => {
    expect(reviewOffer(entry(), undefined)).toEqual({ kind: 'read_only', why: 'user_unknown' });
    expect(reviewOffer(entry({ reviewer_user_id: null }), ME)).toEqual({
      kind: 'read_only',
      why: 'another_reviewer',
    });
  });
});

describe('reviewOffer: a refused or escalated case ends only in a safety close (AC-05)', () => {
  it('offers the safety close and no result, no send-back, in every combination', () => {
    const refused = ['SAFETY_CHECK_REFUSED', 'MEDIA_FAILED'] as const;
    const cases = [
      entry({ hold_reasons: ['SAFETY_CHECK_REFUSED'] }),
      entry({ hold_reasons: [...refused] }),
      entry({ safety_escalation_recorded: true }),
      // an escalation outranks a policy hold
      entry({ safety_escalation_recorded: true, hold_reasons: ['NO_ACTIVE_SAFETY_POLICY'] }),
      entry({ safety_escalation_recorded: true, hold_reasons: ['SAFETY_CHECK_REFUSED'] }),
      // however much evidence there is, and however many returns were used
      entry({
        hold_reasons: ['SAFETY_CHECK_REFUSED'],
        usable_media_count: 9,
        evidence_returns_used: 0,
      }),
      entry({
        safety_escalation_recorded: true,
        usable_media_count: 0,
        uploads_in_progress_count: 3,
      }),
    ];
    for (const item of cases) {
      const offer = reviewOffer(item, ME);
      expect(offer.kind, JSON.stringify(item)).toBe('safety_close_only');
      expect(offer).not.toHaveProperty('result');
      expect(offer).not.toHaveProperty('sendBack');
      expect(offer).not.toHaveProperty('complete');
    }
    expect(reviewOffer(entry({ safety_escalation_recorded: true }), ME)).toEqual({
      kind: 'safety_close_only',
      why: 'escalation_recorded',
    });
    expect(reviewOffer(entry({ hold_reasons: ['SAFETY_CHECK_REFUSED'] }), ME)).toEqual({
      kind: 'safety_close_only',
      why: 'check_refused',
    });
  });
});

describe('reviewOffer: a case held for a person (AC-06)', () => {
  it.each(HELD)(
    'offers the written result and the send-back for %s with evidence to stand on',
    (reason) => {
      expect(
        reviewOffer(
          entry({ hold_reasons: [reason], usable_media_count: 1, uploads_in_progress_count: 0 }),
          ME,
        ),
      ).toEqual({ kind: 'held_for_person', result: { offered: true }, sendBack: true });
    },
  );

  it('does not offer the written result with no usable upload, and says why; send-back stays', () => {
    expect(
      reviewOffer(entry({ hold_reasons: ['NO_ACTIVE_SAFETY_POLICY'], usable_media_count: 0 }), ME),
    ).toEqual({
      kind: 'held_for_person',
      result: { offered: false, why: 'no_usable_media' },
      sendBack: true,
      // A-27: "asks for more evidence or closes the case"
      safetyClose: true,
    });
  });

  it('does not offer the written result while an upload is arriving, even with usable ones', () => {
    expect(
      reviewOffer(
        entry({
          hold_reasons: ['SAFETY_POLICY_REVIEW_REQUIRED'],
          usable_media_count: 4,
          uploads_in_progress_count: 1,
        }),
        ME,
      ),
    ).toEqual({
      kind: 'held_for_person',
      result: { offered: false, why: 'upload_in_progress' },
      sendBack: true,
    });
  });

  it('a failed upload beside good evidence does not stop the result', () => {
    expect(
      reviewOffer(
        entry({ hold_reasons: ['NO_ACTIVE_SAFETY_POLICY', 'MEDIA_FAILED'], usable_media_count: 1 }),
        ME,
      ),
    ).toMatchObject({ kind: 'held_for_person', result: { offered: true } });
  });
});

describe('reviewOffer: an ordinary review (AC-07)', () => {
  it('offers complete and send-back, and nothing that writes a result', () => {
    expect(reviewOffer(entry(), ME)).toEqual({ kind: 'ordinary', complete: true, sendBack: true });
    expect(reviewOffer(entry({ hold_reasons: ['MEDIA_FAILED'] }), ME)).toEqual({
      kind: 'ordinary',
      complete: true,
      sendBack: true,
    });
  });

  it('offers nothing for a status it does not know', () => {
    expect(reviewOffer(entry({ status: 'COMPLETED' }), ME)).toEqual({ kind: 'none' });
    expect(reviewOffer(entry({ status: 'SOMETHING_NEW' }), ME)).toEqual({ kind: 'none' });
  });
});

describe('reviewOffer: the safety close for a case held for a person (plan M-8; A-20, A-27, runbook step 5)', () => {
  it('is offered only when nothing usable is there to stand a result on', () => {
    const base = { hold_reasons: ['NO_ACTIVE_SAFETY_POLICY' as const] };
    expect(reviewOffer(entry({ ...base, usable_media_count: 0 }), ME)).toHaveProperty(
      'safetyClose',
      true,
    );
    // a result is allowed: no close
    expect(reviewOffer(entry({ ...base, usable_media_count: 2 }), ME)).not.toHaveProperty(
      'safetyClose',
    );
    // an upload is still arriving (even with nothing usable yet): wait or send back, no close
    expect(
      reviewOffer(entry({ ...base, usable_media_count: 0, uploads_in_progress_count: 1 }), ME),
    ).not.toHaveProperty('safetyClose');
    expect(
      reviewOffer(entry({ ...base, usable_media_count: 3, uploads_in_progress_count: 1 }), ME),
    ).not.toHaveProperty('safetyClose');
  });

  it('is offered for a policy review as for no policy', () => {
    expect(
      reviewOffer(
        entry({ hold_reasons: ['SAFETY_POLICY_REVIEW_REQUIRED'], usable_media_count: 0 }),
        ME,
      ),
    ).toMatchObject({ kind: 'held_for_person', safetyClose: true, sendBack: true });
  });
});

describe('reviewOffer: an unknown hold reason denies (minor 7)', () => {
  it('offers nothing for a reason it was not told about, but MEDIA_FAILED alone falls through', () => {
    const unknown = entry({ hold_reasons: ['SOMETHING_NEW' as never] });
    expect(reviewOffer(unknown, ME)).toEqual({ kind: 'none' });
    expect(
      reviewOffer(
        entry({ hold_reasons: ['NO_ACTIVE_SAFETY_POLICY', 'SOMETHING_NEW' as never] }),
        ME,
      ),
    ).toEqual({ kind: 'none' });
    expect(reviewOffer(entry({ hold_reasons: ['MEDIA_FAILED'] }), ME).kind).toBe('ordinary');
    // a recorded escalation still ends in the safety close whatever else is said
    expect(
      reviewOffer(
        entry({ safety_escalation_recorded: true, hold_reasons: ['SOMETHING_NEW' as never] }),
        ME,
      ).kind,
    ).toBe('safety_close_only');
  });
});
