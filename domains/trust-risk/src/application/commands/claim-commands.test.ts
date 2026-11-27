import { AppError, isAppError } from '@fixora/platform-errors';
import type { Transaction } from '@fixora/platform-database';
import { createLogger, createMemorySink, NOOP_TELEMETRY } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import { POLICY_UNRESOLVED, unresolved } from '@fixora/platform-policy';
import { describe, expect, test } from 'vitest';

import type { ClaimAggregate, ClaimTransition } from '../../domain/aggregates/claim.js';
import type { ClaimRepository } from '../../domain/aggregates/claim-repository.js';
import {
  CLAIM_DECISION_SEPARATION_REQUIRED,
  CLAIM_OUTCOMES_NOT_APPROVED,
  CLAIM_OUTCOME_NOT_LISTED,
  CLAIM_TRANSITION_INVALID,
  RISK_ACTOR_NOT_PERMITTED,
  RISK_INPUT_SOURCE_UNAVAILABLE,
  RISK_WRITE_REJECTED,
} from '../../domain/errors/risk-errors.js';
import { CLAIM_OUTCOMES_POLICY_NAME } from '../../policies/claim-outcomes.js';
import {
  type OutcomeListReads,
  createDecideClaim,
  createOpenClaim,
  createRecordClaimEvidence,
  createSubmitClaimForReview,
  readOutcomeList,
} from './claim-commands.js';

/*
 * FIX-RISK-009 decisions D-3, D-5 and D-7 over stubs (the reviewer's lessons from FIX-RISK-007):
 * every refusing branch of the outcome list read; the operation id is looked up before anything
 * else is read (a stored step answers without a lock or a list read, and a reused id is refused
 * before the list is read); a refused actor reads nothing; the version is checked before the state;
 * the opener cannot decide, and that is checked before the list is read.
 */

const AT = new Date('2026-11-27T15:00:00.000Z');
const VERSION_ID = '9b8a7c6d-5e4f-4a3b-8c2d-000000090401';
const CLAIM_ID = '8a1b2c3d-4e5f-4a6b-8c9d-000000090201';
const OPENER = { type: 'user' as const, id: '3f2a1b0c-9d8e-4f7a-8b6c-000000090301' };
const DECIDER = { type: 'user' as const, id: '3f2a1b0c-9d8e-4f7a-8b6c-000000090302' };
const OPERATION = '6c5b4a39-2817-4f6e-9d5c-000000090501';
const TX = {
  query: () => Promise.reject(new Error('no statement expected')),
} as unknown as Transaction;

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (isAppError(error)) return error.code;
    throw error;
  }
  throw new Error('expected a refusal');
}

function version(values: Record<string, unknown>, policy = CLAIM_OUTCOMES_POLICY_NAME) {
  return { policy, version: 'v3', values };
}

function reads(
  active: () => Promise<unknown>,
  versionIdOf: (label: string) => Promise<string | undefined> = () => Promise.resolve(VERSION_ID),
): OutcomeListReads & { readonly lookups: string[]; readonly actives: number[] } {
  const lookups: string[] = [];
  const actives: number[] = [];
  return {
    lookups,
    actives,
    activeVersion: () => {
      actives.push(1);
      return active();
    },
    versionIdOf: (label) => {
      lookups.push(label);
      return versionIdOf(label);
    },
  };
}

describe('FIX-RISK-009 readOutcomeList: the approved list in force, or a refusal', () => {
  test('an approved list answers its codes, the version row id and its label', async () => {
    const stub = reads(() => Promise.resolve(version({ outcomeCodes: ['TEST_OUTCOME_A'] })));
    expect(await readOutcomeList(stub, AT)).toEqual({
      codes: ['TEST_OUTCOME_A'],
      policyVersionId: VERSION_ID,
      label: 'v3',
    });
    expect(stub.lookups).toEqual(['v3']);
  });

  test.each([
    ['no ACTIVE version', () => Promise.resolve(undefined)],
    [
      'an ambiguity of resolution (POLICY_UNRESOLVED)',
      () => Promise.reject(new AppError(POLICY_UNRESOLVED)),
    ],
    [
      'a governed placeholder',
      () => Promise.resolve(version({ outcomeCodes: unresolved('OD-W6-16') })),
    ],
    ['a value that is not a list', () => Promise.resolve(version({ outcomeCodes: 'TEST_A' }))],
    ['a list holding a non-string', () => Promise.resolve(version({ outcomeCodes: [1] }))],
    ['an empty list', () => Promise.resolve(version({ outcomeCodes: [] }))],
    ['a malformed entry', () => Promise.resolve(version({ outcomeCodes: ['lower_case'] }))],
    [
      'a version of another policy',
      () => Promise.resolve(version({ outcomeCodes: ['A'] }, 'trust-risk.incident-reasons')),
    ],
    ['a version with an undeclared parameter', () => Promise.resolve(version({ other: ['A'] }))],
  ])('%s is CLAIM_OUTCOMES_NOT_APPROVED and no row is looked up', async (_label, active) => {
    const stub = reads(active);
    expect(await codeOf(readOutcomeList(stub, AT))).toBe(CLAIM_OUTCOMES_NOT_APPROVED.code);
    expect(stub.lookups).toEqual([]);
  });

  test('a version row that cannot be found is CLAIM_OUTCOMES_NOT_APPROVED', async () => {
    const stub = reads(
      () => Promise.resolve(version({ outcomeCodes: ['TEST_OUTCOME_A'] })),
      () => Promise.resolve(undefined),
    );
    expect(await codeOf(readOutcomeList(stub, AT))).toBe(CLAIM_OUTCOMES_NOT_APPROVED.code);
  });

  test('any other failed read is the retryable RISK_INPUT_SOURCE_UNAVAILABLE, never a list', async () => {
    const stub = reads(() => Promise.reject(new Error('database down')));
    const error = await readOutcomeList(stub, AT).catch((caught: unknown) => caught);
    expect(isAppError(error) && error.code).toBe(RISK_INPUT_SOURCE_UNAVAILABLE.code);
    expect(isAppError(error) && error.details).toEqual({ source: 'claim-outcomes' });
    expect(isAppError(error) && error.retryable).toBe(true);
  });
});

function claim(change: Partial<ClaimAggregate> = {}): ClaimAggregate {
  return Object.freeze({
    id: CLAIM_ID,
    workOrderId: '5e7d1c2b-3a4f-4b6c-9d8e-000000090101',
    serviceRequestId: '5e7d1c2b-3a4f-4b6c-9d8e-000000090102',
    incidentId: null,
    status: 'REVIEW' as const,
    outcome: null,
    openedBy: OPENER,
    operationId: '6c5b4a39-2817-4f6e-9d5c-000000090599',
    version: 3,
    createdAt: AT,
    updatedAt: AT,
    ...change,
  });
}

/** A repository stub that records the order of its calls; anything not given rejects. */
function repository(
  calls: string[],
  given: Partial<Record<keyof ClaimRepository, (...args: never[]) => Promise<unknown>>>,
): ClaimRepository {
  return new Proxy({} as ClaimRepository, {
    get(_target, property: string) {
      return (...args: never[]) => {
        calls.push(property);
        const fn = given[property as keyof ClaimRepository];
        return fn === undefined ? Promise.reject(new Error(`unexpected ${property}`)) : fn(...args);
      };
    },
  });
}

const deps = (claims: ClaimRepository, outcomeReads?: OutcomeListReads) => ({
  logger: createLogger({
    identity: { service_name: 'fixora-api', service_version: 't', environment: 'development' },
    sink: createMemorySink(),
  }),
  telemetry: NOOP_TELEMETRY,
  outbox: { append: () => Promise.reject(new Error('no event expected')) } as unknown as Outbox,
  audit: () => Promise.reject(new Error('no audit expected')),
  claims,
  incidents: { load: () => Promise.reject(new Error('no incident read expected')) },
  ...(outcomeReads === undefined ? {} : { outcomeReads: () => outcomeReads }),
  labelOf: (_tx: Transaction, stored: ClaimAggregate) =>
    Promise.resolve(stored.outcome === null ? null : 'v3'),
  clock: () => AT,
});

const decideInput = (change: Record<string, unknown> = {}) => ({
  claimId: CLAIM_ID,
  expectedVersion: 3,
  outcomeCode: 'TEST_OUTCOME_A',
  operationId: OPERATION,
  actor: DECIDER,
  ...change,
});

describe('FIX-RISK-009 the claim commands over stubs', () => {
  test('a system actor reads nothing (open, evidence, step)', async () => {
    const calls: string[] = [];
    const claims = repository(calls, {});
    const system = { type: 'system', id: OPENER.id };
    expect(
      await codeOf(
        createOpenClaim(deps(claims)).handle(TX, {
          workOrderId: CLAIM_ID,
          serviceRequestId: CLAIM_ID,
          operationId: OPERATION,
          actor: system,
        }),
      ),
    ).toBe(RISK_ACTOR_NOT_PERMITTED.code);
    expect(
      await codeOf(
        createRecordClaimEvidence(deps(claims)).handle(TX, {
          claimId: CLAIM_ID,
          kind: 'INCIDENT',
          referenceId: CLAIM_ID,
          operationId: OPERATION,
          actor: system,
        }),
      ),
    ).toBe(RISK_ACTOR_NOT_PERMITTED.code);
    expect(
      await codeOf(createDecideClaim(deps(claims)).handle(TX, decideInput({ actor: system }))),
    ).toBe(RISK_ACTOR_NOT_PERMITTED.code);
    expect(calls).toEqual([]);
  });

  test('a stored step of the same request answers first: no lock, no list read, no write', async () => {
    const calls: string[] = [];
    const decided = claim({
      status: 'DECISION',
      version: 4,
      outcome: { code: 'TEST_OUTCOME_A', policyVersionId: VERSION_ID },
    });
    const step: ClaimTransition = {
      id: OPERATION,
      claimId: CLAIM_ID,
      from: 'REVIEW',
      to: 'DECISION',
      actor: DECIDER,
      operationId: OPERATION,
      occurredAt: AT,
    };
    const outcome = reads(() => Promise.reject(new Error('the list was read')));
    const claims = repository(calls, {
      findTransitionByOperation: () => Promise.resolve(step),
      load: () => Promise.resolve(decided),
    });
    // the label read goes through the policy version read repository: give the stub a transaction
    const tx = {
      query: () =>
        Promise.resolve({
          rows: [{ id: VERSION_ID, label: 'v3', policy_name: CLAIM_OUTCOMES_POLICY_NAME }],
        }),
    } as unknown as Transaction;
    const result = await createDecideClaim(deps(claims, outcome))
      .handle(tx, decideInput())
      .catch((error: unknown) => error);
    expect(calls).toEqual(['findTransitionByOperation', 'load']);
    expect(outcome.actives).toEqual([]);
    expect(result).toMatchObject({ replayed: true, claim: { status: 'DECISION', version: 4 } });
  });

  test('an operation id stored for another step or outcome is RISK_WRITE_REJECTED before any lock or list read', async () => {
    const outcome = reads(() => Promise.reject(new Error('the list was read')));
    const cases: { readonly step: Partial<ClaimTransition>; readonly stored?: ClaimAggregate }[] = [
      { step: { to: 'REVIEW', from: 'EVIDENCE_GATHERING' } },
      { step: { claimId: '8a1b2c3d-4e5f-4a6b-8c9d-000000090299' } },
      { step: { actor: OPENER } },
      {
        step: {},
        stored: claim({
          status: 'DECISION',
          outcome: { code: 'TEST_OUTCOME_B', policyVersionId: VERSION_ID },
        }),
      },
    ];
    for (const { step, stored } of cases) {
      const calls: string[] = [];
      const claims = repository(calls, {
        findTransitionByOperation: () =>
          Promise.resolve({
            id: OPERATION,
            claimId: CLAIM_ID,
            from: 'REVIEW',
            to: 'DECISION',
            actor: DECIDER,
            operationId: OPERATION,
            occurredAt: AT,
            ...step,
          }),
        load: () => Promise.resolve(stored),
      });
      expect(await codeOf(createDecideClaim(deps(claims, outcome)).handle(TX, decideInput()))).toBe(
        RISK_WRITE_REJECTED.code,
      );
      expect(calls).not.toContain('lock');
      expect(calls).not.toContain('advance');
    }
    expect(outcome.actives).toEqual([]);
  });

  test('the version is checked before the state, and both before the list', async () => {
    const outcome = reads(() => Promise.reject(new Error('the list was read')));
    const run = (stored: ClaimAggregate) => {
      const calls: string[] = [];
      const claims = repository(calls, {
        findTransitionByOperation: () => Promise.resolve(undefined),
        lock: () => Promise.resolve(stored),
      });
      return codeOf(createDecideClaim(deps(claims, outcome)).handle(TX, decideInput()));
    };
    expect(await run(claim({ status: 'OPEN', version: 1 }))).toBe('VERSION_CONFLICT');
    expect(await run(claim({ status: 'DECISION', version: 3 }))).toBe(
      CLAIM_TRANSITION_INVALID.code,
    );
    expect(outcome.actives).toEqual([]);
  });

  test('the opener may not decide: refused before the list is read', async () => {
    const outcome = reads(() => Promise.reject(new Error('the list was read')));
    const calls: string[] = [];
    const claims = repository(calls, {
      findTransitionByOperation: () => Promise.resolve(undefined),
      lock: () => Promise.resolve(claim()),
    });
    expect(
      await codeOf(
        createDecideClaim(deps(claims, outcome)).handle(TX, decideInput({ actor: OPENER })),
      ),
    ).toBe(CLAIM_DECISION_SEPARATION_REQUIRED.code);
    expect(outcome.actives).toEqual([]);
    expect(calls).not.toContain('advance');
  });

  test('no list, or a code not on it, refuses the decision and nothing moves', async () => {
    for (const [active, code] of [
      [() => Promise.resolve(undefined), CLAIM_OUTCOMES_NOT_APPROVED.code],
      [
        () => Promise.resolve(version({ outcomeCodes: ['TEST_OUTCOME_B'] })),
        CLAIM_OUTCOME_NOT_LISTED.code,
      ],
    ] as const) {
      const calls: string[] = [];
      const claims = repository(calls, {
        findTransitionByOperation: () => Promise.resolve(undefined),
        lock: () => Promise.resolve(claim()),
      });
      expect(
        await codeOf(createDecideClaim(deps(claims, reads(active))).handle(TX, decideInput())),
      ).toBe(code);
      expect(calls).not.toContain('advance');
    }
  });

  test('a stored open answers first: the incident is not read again', async () => {
    const calls: string[] = [];
    const stored = claim({
      status: 'OPEN',
      version: 1,
      operationId: OPERATION,
      incidentId: CLAIM_ID,
    });
    const claims = repository(calls, { findByOperation: () => Promise.resolve(stored) });
    const result = await createOpenClaim(deps(claims)).handle(TX, {
      workOrderId: stored.workOrderId,
      serviceRequestId: stored.serviceRequestId,
      incidentId: CLAIM_ID,
      operationId: OPERATION,
      actor: OPENER,
    });
    expect(result.replayed).toBe(true);
    expect(calls).toEqual(['findByOperation']);
    // the same operation id for another claim is refused, still without reading the incident
    expect(
      await codeOf(
        createOpenClaim(deps(claims)).handle(TX, {
          workOrderId: stored.workOrderId,
          serviceRequestId: stored.serviceRequestId,
          incidentId: null,
          operationId: OPERATION,
          actor: OPENER,
        }),
      ),
    ).toBe(RISK_WRITE_REJECTED.code);
  });

  test('a stored evidence answers first: no lock, no incident read', async () => {
    const calls: string[] = [];
    const claims = repository(calls, {
      findEvidenceByOperation: () =>
        Promise.resolve({
          id: OPERATION,
          claimId: CLAIM_ID,
          kind: 'INCIDENT',
          referenceId: CLAIM_ID,
          recordedBy: OPENER,
          operationId: OPERATION,
          recordedAt: AT,
        }),
      load: () => Promise.resolve(claim({ status: 'EVIDENCE_GATHERING', version: 2 })),
    });
    const result = await createRecordClaimEvidence(deps(claims)).handle(TX, {
      claimId: CLAIM_ID,
      kind: 'INCIDENT',
      referenceId: CLAIM_ID,
      operationId: OPERATION,
      actor: OPENER,
    });
    expect(result.replayed).toBe(true);
    expect(calls).toEqual(['findEvidenceByOperation', 'load']);
  });

  test('evidence on a claim past EVIDENCE_GATHERING is CLAIM_TRANSITION_INVALID before any reference read', async () => {
    const calls: string[] = [];
    const claims = repository(calls, {
      findEvidenceByOperation: () => Promise.resolve(undefined),
      lock: () => Promise.resolve(claim({ status: 'REVIEW' })),
    });
    expect(
      await codeOf(
        createRecordClaimEvidence(deps(claims)).handle(TX, {
          claimId: CLAIM_ID,
          kind: 'INCIDENT',
          referenceId: CLAIM_ID,
          operationId: OPERATION,
          actor: OPENER,
        }),
      ),
    ).toBe(CLAIM_TRANSITION_INVALID.code);
    expect(calls).toEqual(['findEvidenceByOperation', 'lock']);
  });

  test('a step from the wrong state is CLAIM_TRANSITION_INVALID and names the state and operation', async () => {
    const claims = repository([], {
      findTransitionByOperation: () => Promise.resolve(undefined),
      lock: () => Promise.resolve(claim({ status: 'OPEN', version: 3 })),
    });
    const error = await createSubmitClaimForReview(deps(claims))
      .handle(TX, { claimId: CLAIM_ID, expectedVersion: 3, operationId: OPERATION, actor: OPENER })
      .catch((caught: unknown) => caught);
    expect(isAppError(error) && [error.code, error.details]).toEqual([
      CLAIM_TRANSITION_INVALID.code,
      { from: 'OPEN', operation: 'submit-review' },
    ]);
  });
});
