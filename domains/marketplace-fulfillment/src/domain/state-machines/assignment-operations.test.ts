import { describe, expect, test } from 'vitest';

import {
  assignTechnician,
  dispatchTechnicianManually,
  endAssignment,
} from './assignment-operations.js';
import {
  CANDIDATE_A,
  CANDIDATE_B,
  EARLIER,
  NOW,
  OFFER_A,
  OFFER_B,
  OPS_USER,
  OTHER_REQUEST_ID,
  OVERRIDE_ID,
  REQUEST_ID,
  TECH_B,
  assignment,
  candidate,
  codeOf,
  eligible,
  ineligible,
  offer,
  request,
} from './fixtures.test-support.js';

const offerPath = {
  request: request('OFFERING'),
  candidate: candidate(),
  offer: offer('ACCEPTED'),
  finding: eligible(),
  activeAssignment: undefined,
  assignedAt: NOW,
};

describe('assignTechnician: an assignment rests on an ACCEPTED offer (review note n-1)', () => {
  test('OFFERING -> ASSIGNED with the assignment and the request change together', () => {
    const result = assignTechnician(offerPath);
    expect(result.assignment).toEqual({
      matchCandidateId: CANDIDATE_A,
      jobOfferId: OFFER_A,
      assignedAt: NOW,
    });
    expect(result.request).toEqual({ id: REQUEST_ID, state: 'ASSIGNED', version: 3 });
    expect(result.transition).toMatchObject({
      operation: 'assignRequest',
      from: 'OFFERING',
      to: 'ASSIGNED',
    });
  });

  test.each(['CREATED', 'OFFERED', 'DECLINED', 'EXPIRED', 'WITHDRAWN'] as const)(
    'an offer in %s is refused',
    (state) => {
      expect(codeOf(() => assignTechnician({ ...offerPath, offer: offer(state) })).code).toBe(
        'FULFILLMENT_OFFER_NOT_ACCEPTED',
      );
    },
  );

  test('no offer at all is refused on the automated path', () => {
    expect(codeOf(() => assignTechnician({ ...offerPath, offer: null })).code).toBe(
      'FULFILLMENT_OFFER_NOT_ACCEPTED',
    );
  });

  test('invariant 2: an active assignment refuses a second; an ended one does not', () => {
    expect(
      codeOf(() => assignTechnician({ ...offerPath, activeAssignment: assignment() })).code,
    ).toBe('FULFILLMENT_ACTIVE_ASSIGNMENT_EXISTS');
    expect(() =>
      assignTechnician({ ...offerPath, activeAssignment: assignment({ endedAt: NOW }) }),
    ).not.toThrow();
  });

  test('invariant 2 (security F-): a record with no usable endedAt counts as active, never as ended', () => {
    for (const endedAt of [undefined, 'x', 0]) {
      expect(
        codeOf(() =>
          assignTechnician({
            ...offerPath,
            activeAssignment: assignment({ endedAt: endedAt as never }),
          }),
        ).code,
      ).toBe('FULFILLMENT_ACTIVE_ASSIGNMENT_EXISTS');
    }
  });

  test('invariant 1: a withdrawn admission is refused (the FIX-FUL-001 characterization, flipped)', () => {
    expect(
      codeOf(() =>
        assignTechnician({ ...offerPath, candidate: candidate({ withdrawnAt: EARLIER }) }),
      ).code,
    ).toBe('FULFILLMENT_ADMISSION_WITHDRAWN');
  });

  test.each([
    ['a lapsed eligibility', { ...offerPath, finding: ineligible() }, 'FULFILLMENT_NOT_ELIGIBLE'],
    [
      'an undetermined eligibility',
      { ...offerPath, finding: null },
      'FULFILLMENT_ELIGIBILITY_UNDETERMINED',
    ],
    [
      'an offer of another request',
      { ...offerPath, offer: offer('ACCEPTED', { serviceRequestId: OTHER_REQUEST_ID }) },
      'FULFILLMENT_PRECONDITION_NOT_MET',
    ],
    [
      'an offer under another admission',
      { ...offerPath, offer: offer('ACCEPTED', { id: OFFER_B, matchCandidateId: CANDIDATE_B }) },
      'FULFILLMENT_PRECONDITION_NOT_MET',
    ],
    [
      'an offer of another technician',
      { ...offerPath, offer: offer('ACCEPTED', { technicianId: TECH_B }) },
      'FULFILLMENT_PRECONDITION_NOT_MET',
    ],
    [
      'an admission of another request',
      { ...offerPath, candidate: candidate({ serviceRequestId: OTHER_REQUEST_ID }) },
      'FULFILLMENT_PRECONDITION_NOT_MET',
    ],
    [
      'an overridden admission',
      {
        ...offerPath,
        candidate: candidate({ eligibilityResult: 'OVERRIDDEN', overrideId: OVERRIDE_ID }),
      },
      'FULFILLMENT_PRECONDITION_NOT_MET',
    ],
    [
      'a MANUAL_DISPATCH request (its own rule applies)',
      { ...offerPath, request: request('MANUAL_DISPATCH') },
      'FULFILLMENT_PRECONDITION_NOT_MET',
    ],
    [
      'a request that is not open',
      { ...offerPath, request: request('CANCELLED') },
      'FULFILLMENT_INVALID_STATE_TRANSITION',
    ],
  ])('%s is refused', (_name, input, code) => {
    expect(codeOf(() => assignTechnician(input)).code).toBe(code);
  });
});

describe('dispatchTechnicianManually: invariant 6', () => {
  const manual = {
    actor: { kind: 'OPERATIONS', userId: OPS_USER } as const,
    request: request('MANUAL_DISPATCH'),
    candidate: candidate(),
    finding: eligible(),
    activeAssignment: undefined,
    assignedAt: NOW,
  };

  test('MANUAL_DISPATCH -> ASSIGNED with no offer, after the same eligibility check', () => {
    const result = dispatchTechnicianManually(manual);
    expect(result.assignment).toEqual({
      matchCandidateId: CANDIDATE_A,
      jobOfferId: null,
      assignedAt: NOW,
    });
    expect(result.request.state).toBe('ASSIGNED');
  });

  test('an ineligible technician is refused, whatever the actor', () => {
    expect(
      codeOf(() =>
        dispatchTechnicianManually({ ...manual, finding: ineligible(undefined, ['ZONE']) }),
      ),
    ).toEqual({
      code: 'FULFILLMENT_NOT_ELIGIBLE',
      details: { reason_codes: ['ZONE'] },
    });
    expect(codeOf(() => dispatchTechnicianManually({ ...manual, finding: null })).code).toBe(
      'FULFILLMENT_ELIGIBILITY_UNDETERMINED',
    );
  });

  test('an overridden admission is refused while the override path is closed', () => {
    expect(
      codeOf(() =>
        dispatchTechnicianManually({
          ...manual,
          candidate: candidate({ eligibilityResult: 'OVERRIDDEN', overrideId: OVERRIDE_ID }),
          override: { overrideId: OVERRIDE_ID },
        }),
      ).code,
    ).toBe('FULFILLMENT_OVERRIDE_NOT_AUTHORIZED');
  });

  test('a withdrawn admission, a second assignment and an offer-path request are refused', () => {
    expect(
      codeOf(() =>
        dispatchTechnicianManually({ ...manual, candidate: candidate({ withdrawnAt: EARLIER }) }),
      ).code,
    ).toBe('FULFILLMENT_ADMISSION_WITHDRAWN');
    expect(
      codeOf(() => dispatchTechnicianManually({ ...manual, activeAssignment: assignment() })).code,
    ).toBe('FULFILLMENT_ACTIVE_ASSIGNMENT_EXISTS');
    expect(
      codeOf(() => dispatchTechnicianManually({ ...manual, request: request('OFFERING') })).code,
    ).toBe('FULFILLMENT_PRECONDITION_NOT_MET');
    expect(
      codeOf(() => dispatchTechnicianManually({ ...manual, request: request('ASSIGNED') })).code,
    ).toBe('FULFILLMENT_INVALID_STATE_TRANSITION');
  });

  test('a caller that is not an Operations actor with a user id is the caller error', () => {
    expect(() =>
      dispatchTechnicianManually({
        ...manual,
        actor: { kind: 'TECHNICIAN', userId: OPS_USER } as never,
      }),
    ).toThrow(TypeError);
    expect(() =>
      dispatchTechnicianManually({ ...manual, actor: { kind: 'OPERATIONS', userId: 'x' } }),
    ).toThrow(TypeError);
  });
});

describe('endAssignment: ACTIVE -> ENDED, with its reason (FIX-FUL-008 D-8)', () => {
  test('REQUEST_CANCELLED is legal only once its request is CANCELLED, and not before the assignment began', () => {
    const cancelled = request('CANCELLED');
    const reason = 'REQUEST_CANCELLED' as const;
    const result = endAssignment(assignment(), { request: cancelled, endedAt: NOW, reason });
    expect(result.end).toEqual({ id: assignment().id, endedAt: NOW, version: 1, reason });
    for (const state of [
      'OFFERING',
      'ASSIGNED',
      'SCHEDULED',
      'UNFULFILLED',
      'MANUAL_DISPATCH',
    ] as const) {
      expect(
        codeOf(() => endAssignment(assignment(), { request: request(state), endedAt: NOW, reason }))
          .details,
      ).toEqual({ precondition: 'REQUEST_NOT_CANCELLED' });
    }
    expect(
      codeOf(() =>
        endAssignment(assignment(), {
          request: request('CANCELLED', { id: OTHER_REQUEST_ID }),
          endedAt: NOW,
          reason,
        }),
      ).code,
    ).toBe('FULFILLMENT_PRECONDITION_NOT_MET');
    expect(
      codeOf(() =>
        endAssignment(assignment(), {
          request: cancelled,
          endedAt: new Date(EARLIER.getTime() - 1),
          reason,
        }),
      ).code,
    ).toBe('FULFILLMENT_PRECONDITION_NOT_MET');
  });

  test('STAFF_TAKEOVER is legal only once the takeover moved its request to MANUAL_DISPATCH (GAP-2)', () => {
    const reason = 'STAFF_TAKEOVER' as const;
    const result = endAssignment(assignment(), {
      request: request('MANUAL_DISPATCH'),
      endedAt: NOW,
      reason,
    });
    expect(result.end.reason).toBe('STAFF_TAKEOVER');
    expect(result.transition).toMatchObject({
      aggregate: 'Assignment',
      from: 'ACTIVE',
      to: 'ENDED',
    });
    for (const state of ['ASSIGNED', 'SCHEDULED', 'CANCELLED', 'OFFERING'] as const) {
      expect(
        codeOf(() => endAssignment(assignment(), { request: request(state), endedAt: NOW, reason }))
          .details,
      ).toEqual({ precondition: 'REQUEST_NOT_MANUAL_DISPATCH' });
    }
  });

  test('FIX-SVC-004 D-10: WORK_COMPLETED is legal only while the request is still ASSIGNED or SCHEDULED (OD-W5-11 option A)', () => {
    const reason = 'WORK_COMPLETED' as const;
    for (const state of ['ASSIGNED', 'SCHEDULED'] as const) {
      const result = endAssignment(assignment(), { request: request(state), endedAt: NOW, reason });
      expect(result.end).toEqual({ id: assignment().id, endedAt: NOW, version: 1, reason });
      expect(result.transition).toMatchObject({
        aggregate: 'Assignment',
        from: 'ACTIVE',
        to: 'ENDED',
      });
    }
    for (const state of ['CANCELLED', 'MANUAL_DISPATCH', 'OFFERING', 'UNFULFILLED'] as const) {
      expect(
        codeOf(() => endAssignment(assignment(), { request: request(state), endedAt: NOW, reason }))
          .details,
      ).toEqual({ precondition: 'REQUEST_NOT_ASSIGNED' });
    }
    // an ended assignment stays ended: the machine has no second end
    expect(
      codeOf(() =>
        endAssignment(
          { ...assignment(), endedAt: NOW },
          { request: request('SCHEDULED'), endedAt: NOW, reason },
        ),
      ).code,
    ).toBe('FULFILLMENT_INVALID_STATE_TRANSITION');
  });

  test('no command may record UNRECORDED or an unknown reason: a programming error', () => {
    for (const reason of ['UNRECORDED', 'OTHER', undefined]) {
      expect(() =>
        endAssignment(assignment(), {
          request: request('CANCELLED'),
          endedAt: NOW,
          reason: reason as never,
        }),
      ).toThrow(TypeError);
    }
  });
});
