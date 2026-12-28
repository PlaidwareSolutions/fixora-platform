import { describe, expect, test } from 'vitest';

import type { JobOffer } from '../aggregates/model.js';

import {
  CANDIDATE_A,
  CANDIDATE_B,
  EARLIER,
  LATER,
  NOW,
  OFFER_A,
  OFFER_B,
  OTHER_REQUEST_ID,
  TECH_A,
  TECH_B,
  candidate,
  codeOf,
  eligible,
  ineligible,
  offer,
  request,
} from './fixtures.test-support.js';
import {
  acceptOffer,
  createJobOffer,
  declineOffer,
  expireOffer,
  isLiveOffer,
  offersToWithdrawForAdmission,
  sendOffer,
  withdrawOffer,
} from './job-offer-operations.js';

const technician = { kind: 'TECHNICIAN', technicianId: TECH_A } as const;
const offering = request('OFFERING');

test('a live offer is open and can still be accepted: `expires_at` itself is too late', () => {
  const sent = offer('OFFERED', { expiresAt: LATER });
  expect(isLiveOffer(offer('CREATED', { expiresAt: null }), NOW)).toBe(true);
  expect(isLiveOffer(sent, new Date(LATER.getTime() - 1))).toBe(true);
  expect(isLiveOffer(sent, LATER)).toBe(false);
  expect(isLiveOffer(offer('DECLINED', { expiresAt: LATER }), NOW)).toBe(false);
});

describe('createJobOffer (invariant 1)', () => {
  const base = {
    request: offering,
    candidate: candidate(),
    finding: eligible(),
    existingOffers: [],
    now: NOW,
  };

  test('an eligible, current admission under an OFFERING request yields a new offer', () => {
    expect(createJobOffer(base).offer).toEqual({ matchCandidateId: CANDIDATE_A });
    expect(createJobOffer(base).requestClaim).toEqual({
      id: offering.id,
      state: 'OFFERING',
      version: offering.version,
    });
  });

  test.each([
    [
      'a request not OFFERING',
      { ...base, request: request('MATCHING') },
      'FULFILLMENT_PRECONDITION_NOT_MET',
    ],
    [
      'a WITHDRAWN admission',
      { ...base, candidate: candidate({ withdrawnAt: NOW }) },
      'FULFILLMENT_ADMISSION_WITHDRAWN',
    ],
    [
      'another request’s admission',
      { ...base, candidate: candidate({ serviceRequestId: OTHER_REQUEST_ID }) },
      'FULFILLMENT_PRECONDITION_NOT_MET',
    ],
    [
      'an OVERRIDDEN admission',
      { ...base, candidate: candidate({ eligibilityResult: 'OVERRIDDEN' }) },
      'FULFILLMENT_PRECONDITION_NOT_MET',
    ],
    ['an ineligible finding', { ...base, finding: ineligible() }, 'FULFILLMENT_NOT_ELIGIBLE'],
    ['no finding', { ...base, finding: null }, 'FULFILLMENT_ELIGIBILITY_UNDETERMINED'],
  ])('%s is refused', (_name, input, code) => {
    expect(codeOf(() => createJobOffer(input)).code).toBe(code);
  });

  test('an open offer under a WITHDRAWN admission blocks the re-admission until it is closed', () => {
    const stale = offer('OFFERED', { matchCandidateId: CANDIDATE_B });
    const input = { ...base, existingOffers: [stale] };
    expect(codeOf(() => createJobOffer(input))).toEqual({
      code: 'FULFILLMENT_OPEN_OFFER_EXISTS',
      details: { other_admission: true },
    });
    const closed = withdrawOffer(stale, { reasonCode: 'ADMISSION_WITHDRAWN' });
    expect(closed.change.state).toBe('WITHDRAWN');
    expect(
      createJobOffer({
        ...input,
        existingOffers: [offer('WITHDRAWN', { matchCandidateId: CANDIDATE_B })],
      }).offer,
    ).toEqual({
      matchCandidateId: CANDIDATE_A,
    });
  });

  test('F-1: an ACCEPTED offer on the request closes it to every new offer, send and acceptance', () => {
    const accepted = offer('ACCEPTED', {
      id: OFFER_B,
      technicianId: TECH_B,
      matchCandidateId: CANDIDATE_B,
    });
    expect(codeOf(() => createJobOffer({ ...base, existingOffers: [accepted] })).code).toBe(
      'FULFILLMENT_OFFER_ALREADY_ACCEPTED',
    );
    // an accepted offer of another request is no obstacle
    expect(() =>
      createJobOffer({
        ...base,
        existingOffers: [{ ...accepted, serviceRequestId: OTHER_REQUEST_ID }],
      }),
    ).not.toThrow();
  });

  test('a second open offer under the same admission is refused, a closed or other technician’s is not', () => {
    expect(
      codeOf(() => createJobOffer({ ...base, existingOffers: [offer('CREATED')] })).details,
    ).toEqual({ other_admission: false });
    for (const closed of ['DECLINED', 'EXPIRED', 'WITHDRAWN'] as const) {
      expect(() => createJobOffer({ ...base, existingOffers: [offer(closed)] })).not.toThrow();
    }
    expect(() =>
      createJobOffer({ ...base, existingOffers: [offer('OFFERED', { technicianId: TECH_B })] }),
    ).not.toThrow();
  });

  test('offersToWithdrawForAdmission lists exactly the open offers under that admission', () => {
    const offers = [
      offer('CREATED'),
      offer('OFFERED', { id: OFFER_B }),
      offer('ACCEPTED', { id: '45454545-4545-4545-8545-454545454546' }),
      offer('OFFERED', {
        id: '45454545-4545-4545-8545-454545454547',
        matchCandidateId: CANDIDATE_B,
      }),
    ];
    expect(offersToWithdrawForAdmission(offers, CANDIDATE_A).map((o) => o.id)).toEqual([
      OFFER_A,
      OFFER_B,
    ]);
  });
});

describe('sendOffer', () => {
  const input = {
    request: offering,
    candidate: candidate(),
    finding: eligible(),
    siblingOffers: [],
    offeredAt: NOW,
    expiresAt: LATER,
  };

  test('CREATED -> OFFERED carries the supplied times; no default length exists', () => {
    const result = sendOffer(offer('CREATED'), input);
    expect(result.change).toEqual({
      id: OFFER_A,
      state: 'OFFERED',
      version: 2,
      offeredAt: NOW,
      expiresAt: LATER,
    });
    expect(result.transition).toMatchObject({
      aggregate: 'JobOffer',
      operation: 'sendOffer',
      from: 'CREATED',
      to: 'OFFERED',
      versionRead: 2,
    });
  });

  test.each([
    [
      'an expiry not after the offer',
      { ...input, expiresAt: NOW },
      'FULFILLMENT_PRECONDITION_NOT_MET',
    ],
    [
      'a withdrawn admission',
      { ...input, candidate: candidate({ withdrawnAt: NOW }) },
      'FULFILLMENT_ADMISSION_WITHDRAWN',
    ],
    [
      'a request not OFFERING',
      { ...input, request: request('CANCELLED') },
      'FULFILLMENT_PRECONDITION_NOT_MET',
    ],
    ['a lapsed eligibility', { ...input, finding: ineligible() }, 'FULFILLMENT_NOT_ELIGIBLE'],
    [
      'another admission',
      { ...input, candidate: candidate({ id: CANDIDATE_B }) },
      'FULFILLMENT_PRECONDITION_NOT_MET',
    ],
  ])('%s is refused', (_name, bad, code) => {
    expect(codeOf(() => sendOffer(offer('CREATED'), bad)).code).toBe(code);
  });

  test('an invalid time is the caller error', () => {
    expect(() => sendOffer(offer('CREATED'), { ...input, expiresAt: new Date('x') })).toThrow(
      TypeError,
    );
  });
});

describe('sendOffer with an accepted offer on the request (F-1)', () => {
  const input = {
    request: offering,
    candidate: candidate(),
    finding: eligible(),
    siblingOffers: [] as JobOffer[],
    offeredAt: NOW,
    expiresAt: LATER,
  };

  test('is refused, and otherwise returns the request claim', () => {
    const accepted = offer('ACCEPTED', {
      id: OFFER_B,
      technicianId: TECH_B,
      matchCandidateId: CANDIDATE_B,
    });
    expect(
      codeOf(() => sendOffer(offer('CREATED'), { ...input, siblingOffers: [accepted] })).code,
    ).toBe('FULFILLMENT_OFFER_ALREADY_ACCEPTED');
    expect(sendOffer(offer('CREATED'), input).requestClaim).toEqual({
      id: offering.id,
      state: 'OFFERING',
      version: offering.version,
    });
  });
});

describe('acceptOffer (invariants 1, 3 and 4)', () => {
  const input = {
    actor: technician,
    request: offering,
    candidate: candidate(),
    finding: eligible(),
    siblingOffers: [],
    now: NOW,
  };

  test('OFFERED -> ACCEPTED, claiming the request under the version read', () => {
    const result = acceptOffer(offer('OFFERED'), input);
    expect(result.change).toEqual({ id: OFFER_A, state: 'ACCEPTED', version: 2, respondedAt: NOW });
    expect(result.requestClaim).toEqual({
      id: offering.id,
      state: 'OFFERING',
      version: offering.version,
    });
    expect(result.withdrawals).toEqual([]);
  });

  test('it withdraws every other open offer on the request and leaves closed ones alone', () => {
    const siblings = [
      offer('OFFERED', { id: OFFER_B, technicianId: TECH_B, matchCandidateId: CANDIDATE_B }),
      offer('CREATED', { id: '45454545-4545-4545-8545-454545454546', technicianId: TECH_B }),
      offer('DECLINED', { id: '45454545-4545-4545-8545-454545454547', technicianId: TECH_B }),
      offer('OFFERED', {
        id: '45454545-4545-4545-8545-454545454548',
        serviceRequestId: OTHER_REQUEST_ID,
      }),
    ];
    const result = acceptOffer(offer('OFFERED'), {
      ...input,
      siblingOffers: [offer('OFFERED'), ...siblings],
    });
    expect(result.withdrawals.map((w) => [w.change.id, w.change.state])).toEqual([
      [OFFER_B, 'WITHDRAWN'],
      ['45454545-4545-4545-8545-454545454546', 'WITHDRAWN'],
    ]);
  });

  test('F-1 (reviewer P1): a second technician cannot accept after the first; nothing is returned', () => {
    const first = offer('ACCEPTED', {
      id: OFFER_B,
      technicianId: TECH_B,
      matchCandidateId: CANDIDATE_B,
    });
    expect(
      codeOf(() => acceptOffer(offer('OFFERED'), { ...input, siblingOffers: [first] })).code,
    ).toBe('FULFILLMENT_OFFER_ALREADY_ACCEPTED');
    // an accepted offer of another request does not count
    expect(() =>
      acceptOffer(offer('OFFERED'), {
        ...input,
        siblingOffers: [{ ...first, serviceRequestId: OTHER_REQUEST_ID }],
      }),
    ).not.toThrow();
  });

  test('only the offer’s own technician may accept', () => {
    for (const actor of [
      { kind: 'TECHNICIAN', technicianId: TECH_B },
      { kind: 'OPERATIONS', technicianId: TECH_A },
    ]) {
      expect(
        codeOf(() => acceptOffer(offer('OFFERED'), { ...input, actor: actor as never })).code,
      ).toBe('FULFILLMENT_ACTOR_NOT_PERMITTED');
    }
  });

  test('an accepted offer cannot be accepted again, and an expired one cannot be accepted at all', () => {
    expect(codeOf(() => acceptOffer(offer('ACCEPTED'), input)).code).toBe(
      'FULFILLMENT_INVALID_STATE_TRANSITION',
    );
    expect(codeOf(() => acceptOffer(offer('OFFERED'), { ...input, now: LATER })).code).toBe(
      'FULFILLMENT_OFFER_EXPIRED',
    );
    expect(
      codeOf(() => acceptOffer(offer('OFFERED'), { ...input, now: new Date(LATER.getTime() + 1) }))
        .code,
    ).toBe('FULFILLMENT_OFFER_EXPIRED');
    expect(() =>
      acceptOffer(offer('OFFERED'), { ...input, now: new Date(LATER.getTime() - 1) }),
    ).not.toThrow();
  });

  test.each([
    [
      'a request no longer OFFERING',
      { ...input, request: request('ASSIGNED') },
      'FULFILLMENT_PRECONDITION_NOT_MET',
    ],
    [
      'a withdrawn admission',
      { ...input, candidate: candidate({ withdrawnAt: EARLIER }) },
      'FULFILLMENT_ADMISSION_WITHDRAWN',
    ],
    [
      'a lapsed eligibility',
      { ...input, finding: ineligible(TECH_A, ['INSURANCE']) },
      'FULFILLMENT_NOT_ELIGIBLE',
    ],
    [
      'an undetermined eligibility',
      { ...input, finding: undefined },
      'FULFILLMENT_ELIGIBILITY_UNDETERMINED',
    ],
  ])('%s is refused', (_name, bad, code) => {
    expect(codeOf(() => acceptOffer(offer('OFFERED'), bad)).code).toBe(code);
  });
});

describe('declineOffer, expireOffer and withdrawOffer', () => {
  test('the own technician declines, whatever their eligibility', () => {
    const result = declineOffer(offer('OFFERED'), { actor: technician, now: NOW });
    expect(result.change).toMatchObject({ state: 'DECLINED', respondedAt: NOW });
    expect(
      codeOf(() =>
        declineOffer(offer('OFFERED'), {
          actor: { kind: 'TECHNICIAN', technicianId: TECH_B },
          now: NOW,
        }),
      ).code,
    ).toBe('FULFILLMENT_ACTOR_NOT_PERMITTED');
  });

  test('expiry is refused before the expiry time and allowed at it', () => {
    expect(codeOf(() => expireOffer(offer('OFFERED'), { now: NOW })).code).toBe(
      'FULFILLMENT_OFFER_NOT_EXPIRED',
    );
    expect(expireOffer(offer('OFFERED'), { now: LATER }).change.state).toBe('EXPIRED');
  });

  test('withdrawal closes a CREATED or OFFERED offer and nothing else; it needs a reason code and no actor', () => {
    expect(withdrawOffer(offer('CREATED'), { reasonCode: 'REQUEST_CLOSED' }).change.state).toBe(
      'WITHDRAWN',
    );
    expect(withdrawOffer(offer('OFFERED'), { reasonCode: 'REQUEST_CLOSED' }).change.state).toBe(
      'WITHDRAWN',
    );
    for (const state of ['ACCEPTED', 'DECLINED', 'EXPIRED', 'WITHDRAWN'] as const) {
      expect(codeOf(() => withdrawOffer(offer(state), { reasonCode: 'X' })).code).toBe(
        'FULFILLMENT_INVALID_STATE_TRANSITION',
      );
    }
    expect(() => withdrawOffer(offer('OFFERED'), { reasonCode: 'lower' })).toThrow(TypeError);
  });

  test('a malformed offer is the caller error', () => {
    expect(() => expireOffer({} as never, { now: NOW })).toThrow(TypeError);
  });
});
