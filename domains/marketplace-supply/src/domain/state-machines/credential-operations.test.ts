import { describe, expect, test } from 'vitest';

import type { Credential } from '../aggregates/model.js';
import { CREDENTIAL_STATUSES } from '../value-objects/vocabulary.js';
import {
  type CredentialOperationResult,
  expireCredential,
  markCredentialExpiring,
  rejectCredential,
  startVerification,
  verifyCredential,
} from './credential-operations.js';
import {
  CONTRACTOR,
  EARLIER,
  NOW,
  REVIEWER,
  USER,
  aggregate,
  credential,
  evidence,
  reviewer,
} from './fixtures.test-support.js';
import {
  CREDENTIAL_OPERATIONS,
  CREDENTIAL_TRANSITIONS,
  type CredentialOperation,
  credentialTarget,
} from './transitions.js';

const decision = { decider: reviewer, technicianUserId: null, now: NOW };

const OPERATIONS: Readonly<
  Record<CredentialOperation, (c: Credential) => CredentialOperationResult>
> = {
  startVerification: (c) => startVerification(c, decision),
  verifyCredential: (c) => verifyCredential(aggregate(c), decision),
  rejectCredential: (c) => rejectCredential(c, { ...decision, reasonCode: 'FIXTURE_REASON' }),
  markCredentialExpiring,
  expireCredential: (c) => expireCredential({ ...c, expiresAt: EARLIER }, NOW),
};

/** The columns the database requires of a state that has been decided. */
const decided = (status: Credential['status']) =>
  credential(
    status,
    status === 'SUBMITTED' || status === 'VERIFYING'
      ? {}
      : { decidedAt: EARLIER, decidedByUserId: REVIEWER },
  );

describe('the credential operations', () => {
  test.each(CREDENTIAL_TRANSITIONS.map((t) => [t.from, t.operation, t.to] as const))(
    '%s -> %s -> %s',
    (from, operation, to) => {
      const c = decided(from);
      const outcome = OPERATIONS[operation](c);
      expect(outcome.state).toMatchObject({ id: c.id, status: to, version: c.version });
      expect(outcome.transition).toMatchObject({ operation, from, to, versionRead: c.version });
    },
  );

  test('every (status, operation) pair is allowed by the table or refused, never undefined', () => {
    for (const status of CREDENTIAL_STATUSES) {
      for (const operation of CREDENTIAL_OPERATIONS) {
        const run = () => OPERATIONS[operation](decided(status));
        if (credentialTarget(status, operation) === undefined) {
          expect(run, `${status} ${operation}`).toThrow(
            expect.objectContaining({
              code: 'SUPPLY_INVALID_STATE_TRANSITION',
              details: { from: status, operation },
            }),
          );
        } else {
          expect(run().state.status, `${status} ${operation}`).toBe(
            credentialTarget(status, operation),
          );
        }
      }
    }
  });

  test('a verification stores the decider and the time (invariant 6)', () => {
    expect(verifyCredential(aggregate(credential('VERIFYING')), decision).state).toMatchObject({
      status: 'VERIFIED',
      decidedAt: NOW,
      decidedByUserId: REVIEWER,
    });
  });

  test('G-5: no expiry, or one already past, cannot be verified', () => {
    for (const expiresAt of [null, EARLIER, NOW]) {
      expect(() =>
        verifyCredential(aggregate(credential('VERIFYING', { expiresAt })), decision),
      ).toThrow(expect.objectContaining({ code: 'SUPPLY_CREDENTIAL_EXPIRY_INVALID' }));
    }
  });

  test('G-5: there must be confirmed evidence to review', () => {
    const c = credential('VERIFYING');
    for (const objects of [
      [],
      [evidence({ verifiedAt: null })],
      [evidence({ deletionStatus: 'DELETED' })],
    ]) {
      expect(() => verifyCredential(aggregate(c, objects), decision)).toThrow(
        expect.objectContaining({ code: 'SUPPLY_CREDENTIAL_EVIDENCE_MISSING' }),
      );
    }
  });

  test('G-5: evidence that was confirmed and then rejected does not count', () => {
    const c = credential('VERIFYING');
    for (const processingStatus of ['REJECTED', 'PENDING_UPLOAD'] as const) {
      expect(
        () => verifyCredential(aggregate(c, [evidence({ processingStatus })]), decision),
        processingStatus,
      ).toThrow(expect.objectContaining({ code: 'SUPPLY_CREDENTIAL_EVIDENCE_MISSING' }));
    }
    expect(
      verifyCredential(
        aggregate(c, [evidence({ processingStatus: 'REJECTED' }), evidence()]),
        decision,
      ).state.status,
    ).toBe('VERIFIED');
  });

  test('invariant 4: the contractor, the holder and an unknown scope cannot decide', () => {
    const c = credential('VERIFYING');
    const submitted = credential('SUBMITTED');
    const own = { ...decision, decider: { userId: REVIEWER, contractorIds: [CONTRACTOR] } };
    const holder = { ...decision, technicianUserId: REVIEWER };
    const unknown = { ...decision, decider: { userId: REVIEWER, contractorIds: null } };
    for (const [input, code] of [
      [own, 'SUPPLY_SELF_APPROVAL_REFUSED'],
      [holder, 'SUPPLY_SELF_APPROVAL_REFUSED'],
      [unknown, 'SUPPLY_DECIDER_SCOPE_UNKNOWN'],
    ] as const) {
      expect(() => verifyCredential(aggregate(c), input)).toThrow(
        expect.objectContaining({ code }),
      );
      // G-OPSW-007-5: nor start the review
      expect(() => startVerification(submitted, input)).toThrow(expect.objectContaining({ code }));
      expect(() => rejectCredential(c, { ...input, reasonCode: 'FIXTURE_REASON' })).toThrow(
        expect.objectContaining({ code }),
      );
    }
  });

  test('a rejection stores its reason and needs one', () => {
    const outcome = rejectCredential(credential('VERIFYING'), {
      ...decision,
      reasonCode: 'FIXTURE_REASON',
    });
    expect(outcome.state).toMatchObject({
      status: 'REJECTED',
      decisionReasonCode: 'FIXTURE_REASON',
      decidedByUserId: REVIEWER,
    });
    expect(() =>
      rejectCredential(credential('VERIFYING'), { ...decision, reasonCode: USER }),
    ).toThrow(TypeError);
  });

  test('G-7: a credential expires only once its time has passed', () => {
    const c = decided('EXPIRING');
    expect(() => expireCredential(c, NOW)).toThrow(
      expect.objectContaining({ code: 'SUPPLY_CREDENTIAL_NOT_EXPIRED' }),
    );
    expect(expireCredential({ ...c, expiresAt: NOW }, NOW).state.status).toBe('EXPIRED');
  });

  test('a later move keeps the earlier decision', () => {
    const c = credential('VERIFIED', { decidedAt: EARLIER, decidedByUserId: REVIEWER });
    expect(markCredentialExpiring(c).state).toMatchObject({
      decidedAt: EARLIER,
      decidedByUserId: REVIEWER,
    });
  });
});
