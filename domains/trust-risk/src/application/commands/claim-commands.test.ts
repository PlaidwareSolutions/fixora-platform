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
  CLAIM_EVIDENCE_ALREADY_RECORDED,
  CLAIM_INCIDENT_MISMATCH,
  CLAIM_OUTCOMES_NOT_APPROVED,
  CLAIM_OUTCOME_NOT_LISTED,
  CLAIM_TRANSITION_INVALID,
  CLAIM_WITHDRAWAL_SEPARATION_REQUIRED,
  RISK_ACTOR_NOT_PERMITTED,
  RISK_INPUT_SOURCE_UNAVAILABLE,
  RISK_WRITE_REJECTED,
} from '../../domain/errors/risk-errors.js';
import { CLAIM_OUTCOMES_POLICY_NAME } from '../../policies/claim-outcomes.js';
import {
  type OutcomeListReads,
  createCloseClaim,
  createDecideClaim,
  createOpenClaim,
  createRecordClaimEvidence,
  createStartClaimRemediation,
  createSubmitClaimForReview,
  createWithdrawClaim,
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
  environment: 'production' as const,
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
    // TX refuses every statement: the answer comes from the stored step and claim only
    const result = await createDecideClaim(deps(claims, outcome))
      .handle(TX, decideInput())
      .catch((error: unknown) => error);
    expect(calls).toEqual(['findTransitionByOperation', 'load']);
    expect(outcome.actives).toEqual([]);
    expect(result).toMatchObject({ replayed: true, claim: { status: 'DECISION', version: 4 } });
  });

  test('an operation id stored for another step or outcome is RISK_WRITE_REJECTED before any lock or list read', async () => {
    const outcome = reads(() => Promise.reject(new Error('the list was read')));
    // review MINOR-2: `load` answers a real decided claim in every case, so only the comparison of
    // the stored step with the request refuses the replay (the test is not vacuous)
    const decidedA = claim({
      status: 'DECISION',
      version: 4,
      outcome: { code: 'TEST_OUTCOME_A', policyVersionId: VERSION_ID },
    });
    const cases: { readonly step: Partial<ClaimTransition>; readonly stored?: ClaimAggregate }[] = [
      { step: { to: 'REVIEW', from: 'EVIDENCE_GATHERING' }, stored: decidedA },
      { step: { claimId: '8a1b2c3d-4e5f-4a6b-8c9d-000000090299' }, stored: decidedA },
      { step: { actor: OPENER }, stored: decidedA },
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

  // founder round 25 (OD-RISK-009-03): the Production rule for production and for any value that is
  // not exactly development or staging (fail closed); the route passes the configured APP_ENV
  test.each([
    ['production', 'production'],
    ['an unset environment', undefined],
    ['an empty environment', ''],
    ['another letter case', 'Development'],
    ['an unknown environment', 'local'],
  ])(
    '%s: the opener may not decide, refused before the list is read',
    async (_name, environment) => {
      const outcome = reads(() => Promise.reject(new Error('the list was read')));
      const calls: string[] = [];
      const claims = repository(calls, {
        findTransitionByOperation: () => Promise.resolve(undefined),
        lock: () => Promise.resolve(claim()),
      });
      expect(
        await codeOf(
          createDecideClaim(deps(claims, outcome)).handle(
            TX,
            decideInput({ actor: OPENER, environment }),
          ),
        ),
      ).toBe(CLAIM_DECISION_SEPARATION_REQUIRED.code);
      expect(outcome.actives).toEqual([]);
      expect(calls).not.toContain('advance');
    },
  );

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

/** Stubs under which a command can succeed: a capturing outbox and audit, a stub repository. */
function working(
  claims: ClaimRepository,
  incidents: { load: (tx: Transaction, id: string) => Promise<unknown> } = {
    load: () => Promise.reject(new Error('no incident read expected')),
  },
) {
  const events: string[] = [];
  const audits: string[] = [];
  const base = deps(claims);
  return {
    events,
    audits,
    deps: {
      ...base,
      outbox: {
        append: (_tx: Transaction, input: { event_type: string }) => {
          events.push(input.event_type);
          return Promise.resolve({});
        },
      } as unknown as Outbox,
      audit: (_tx: Transaction, input: { action: string }) => {
        audits.push(input.action);
        return Promise.resolve({});
      },
      incidents: incidents as never,
    },
  };
}

const stepRow = (
  from: ClaimAggregate['status'],
  to: ClaimAggregate['status'],
): ClaimTransition => ({
  id: OPERATION,
  claimId: CLAIM_ID,
  from,
  to,
  actor: DECIDER,
  operationId: OPERATION,
  occurredAt: AT,
});

describe('FIX-RISK-009 review MINOR-2: which command publishes which event, over stubs', () => {
  const OUTCOME = { code: 'TEST_OUTCOME_A', policyVersionId: VERSION_ID };
  const stepped = (
    from: ClaimAggregate['status'],
    to: ClaimAggregate['status'],
    outcome: typeof OUTCOME | null,
  ) =>
    repository([], {
      findTransitionByOperation: () => Promise.resolve(undefined),
      lock: () => Promise.resolve(claim({ status: from, version: 3, outcome })),
      advance: () =>
        Promise.resolve({
          claim: claim({ status: to, version: 4, outcome: to === 'DECISION' ? OUTCOME : outcome }),
          transition: stepRow(from, to),
        }),
    });
  const stepInput = {
    claimId: CLAIM_ID,
    expectedVersion: 3,
    operationId: OPERATION,
    actor: DECIDER,
  };

  test('OpenClaim publishes CLAIM_OPENED, once, after its audit row', async () => {
    const claims = repository([], {
      findByOperation: () => Promise.resolve(undefined),
      open: () =>
        Promise.resolve({ claim: claim({ status: 'OPEN', version: 1 }), replayed: false }),
    });
    const run = working(claims);
    await createOpenClaim(run.deps).handle(TX, {
      workOrderId: claim().workOrderId,
      serviceRequestId: claim().serviceRequestId,
      operationId: OPERATION,
      actor: OPENER,
    });
    expect(run.audits).toEqual(['risk.claim.open']);
    expect(run.events).toEqual(['fixora.trust_risk.claim_opened']);
  });

  test.each([
    [
      'SubmitClaimForReview',
      createSubmitClaimForReview,
      'EVIDENCE_GATHERING',
      'REVIEW',
      null,
      'risk.claim.review',
      [],
    ],
    [
      'StartClaimRemediation',
      createStartClaimRemediation,
      'DECISION',
      'REMEDIATION',
      OUTCOME,
      'risk.claim.remediation',
      [],
    ],
    [
      'CloseClaim',
      createCloseClaim,
      'REMEDIATION',
      'CLOSED',
      OUTCOME,
      'risk.claim.close',
      ['fixora.trust_risk.claim_closed'],
    ],
  ] as const)(
    '%s audits once and publishes exactly %s',
    async (_name, factory, from, to, outcome, action, events) => {
      const run = working(stepped(from, to, outcome));
      await factory(run.deps).handle(TX, stepInput);
      expect(run.audits).toEqual([action]);
      expect(run.events).toEqual(events);
    },
  );

  test('DecideClaim publishes CLAIM_DECIDED, once', async () => {
    const run = working(stepped('REVIEW', 'DECISION', null));
    await createDecideClaim({
      ...run.deps,
      outcomeReads: () =>
        reads(() => Promise.resolve(version({ outcomeCodes: ['TEST_OUTCOME_A'] }))),
    }).handle(TX, decideInput());
    expect(run.audits).toEqual(['risk.claim.decide']);
    expect(run.events).toEqual(['fixora.trust_risk.claim_decided']);
  });

  test.each(['development', 'staging'] as const)(
    '%s: the opener may decide (founder round 25, OD-RISK-009-03)',
    async (environment) => {
      const run = working(stepped('REVIEW', 'DECISION', null));
      const decided = await createDecideClaim({
        ...run.deps,
        outcomeReads: () =>
          reads(() => Promise.resolve(version({ outcomeCodes: ['TEST_OUTCOME_A'] }))),
      }).handle(TX, decideInput({ actor: OPENER, environment }));
      expect(decided.claim.status).toBe('DECISION');
      expect(run.audits).toEqual(['risk.claim.decide']);
      expect(run.events).toEqual(['fixora.trust_risk.claim_decided']);
    },
  );

  test('RecordClaimEvidence publishes nothing', async () => {
    const claims = repository([], {
      findEvidenceByOperation: () => Promise.resolve(undefined),
      lock: () => Promise.resolve(claim({ status: 'EVIDENCE_GATHERING', version: 2 })),
      listEvidence: () => Promise.resolve([]),
      appendEvidence: () => Promise.resolve(evidenceRow({})),
    });
    const run = working(claims);
    await createRecordClaimEvidence(run.deps).handle(TX, evidenceInput({}));
    expect(run.audits).toEqual(['risk.claim.evidence']);
    expect(run.events).toEqual([]);
  });
});

function evidenceRow(change: Record<string, unknown>) {
  return {
    id: OPERATION,
    claimId: CLAIM_ID,
    kind: 'WORK_ORDER' as const,
    referenceId: claim().workOrderId,
    recordedBy: OPENER,
    operationId: OPERATION,
    recordedAt: AT,
    ...change,
  };
}
function evidenceInput(change: Record<string, unknown>) {
  return {
    claimId: CLAIM_ID,
    kind: 'WORK_ORDER' as const,
    referenceId: claim().workOrderId,
    operationId: OPERATION,
    actor: OPENER,
    ...change,
  };
}

describe('FIX-RISK-009 review MINOR-2: the evidence and incident rules over stubs', () => {
  test('a stored evidence of another request is RISK_WRITE_REJECTED (another kind, reference, claim or recorder), never a replay', async () => {
    for (const change of [
      { kind: 'INCIDENT' },
      { referenceId: '5e7d1c2b-3a4f-4b6c-9d8e-000000090199' },
      { claimId: '8a1b2c3d-4e5f-4a6b-8c9d-000000090299' },
      { recordedBy: DECIDER },
    ]) {
      const calls: string[] = [];
      const claims = repository(calls, {
        findEvidenceByOperation: () => Promise.resolve(evidenceRow(change)),
        load: () => Promise.resolve(claim({ status: 'EVIDENCE_GATHERING', version: 2 })),
      });
      expect(
        await codeOf(createRecordClaimEvidence(working(claims).deps).handle(TX, evidenceInput({}))),
        JSON.stringify(change),
      ).toBe(RISK_WRITE_REJECTED.code);
      expect(calls).toEqual(['findEvidenceByOperation']);
    }
  });

  test('the same reference twice on one claim is CLAIM_EVIDENCE_ALREADY_RECORDED and nothing is appended', async () => {
    const calls: string[] = [];
    const claims = repository(calls, {
      findEvidenceByOperation: () => Promise.resolve(undefined),
      lock: () => Promise.resolve(claim({ status: 'EVIDENCE_GATHERING', version: 2 })),
      listEvidence: () =>
        Promise.resolve([evidenceRow({ operationId: '6c5b4a39-2817-4f6e-9d5c-000000090598' })]),
    });
    const run = working(claims);
    expect(await codeOf(createRecordClaimEvidence(run.deps).handle(TX, evidenceInput({})))).toBe(
      CLAIM_EVIDENCE_ALREADY_RECORDED.code,
    );
    expect(calls).not.toContain('appendEvidence');
    expect(run.audits).toEqual([]);
  });

  test('an incident on another work order is CLAIM_INCIDENT_MISMATCH, on open and as evidence (review NOTE-1)', async () => {
    const elsewhere = {
      load: () =>
        Promise.resolve({ id: OPERATION, workOrderId: '5e7d1c2b-3a4f-4b6c-9d8e-000000090199' }),
    };
    const openCalls: string[] = [];
    const openClaims = repository(openCalls, { findByOperation: () => Promise.resolve(undefined) });
    expect(
      await codeOf(
        createOpenClaim(working(openClaims, elsewhere).deps).handle(TX, {
          workOrderId: claim().workOrderId,
          serviceRequestId: claim().serviceRequestId,
          incidentId: OPERATION,
          operationId: OPERATION,
          actor: OPENER,
        }),
      ),
    ).toBe(CLAIM_INCIDENT_MISMATCH.code);
    expect(openCalls).not.toContain('open');
    const calls: string[] = [];
    const claims = repository(calls, {
      findEvidenceByOperation: () => Promise.resolve(undefined),
      lock: () => Promise.resolve(claim({ status: 'EVIDENCE_GATHERING', version: 2 })),
    });
    expect(
      await codeOf(
        createRecordClaimEvidence(working(claims, elsewhere).deps).handle(
          TX,
          evidenceInput({ kind: 'INCIDENT', referenceId: OPERATION }),
        ),
      ),
    ).toBe(CLAIM_INCIDENT_MISMATCH.code);
    expect(calls).not.toContain('appendEvidence');
  });
});

/*
 * The withdrawal plan, Part B (founder round 25, OD-RISK-009-04 option A; round 31, OD-RISK-009-05
 * option A): WithdrawClaim over stubs. A person only; the operation id first; the version before the
 * state; only OPEN and EVIDENCE_GATHERING; the opener may not withdraw in Production (an unset or
 * unknown environment is Production); a replay writes nothing.
 */
describe('FIX-RISK-009 withdrawal: WithdrawClaim over stubs', () => {
  const withdrawInput = (change: Record<string, unknown> = {}) => ({
    claimId: CLAIM_ID,
    expectedVersion: 1,
    operationId: OPERATION,
    actor: DECIDER,
    environment: 'production' as const,
    ...change,
  });
  const closedStep = (from: ClaimAggregate['status'], actor = DECIDER): ClaimTransition => ({
    id: OPERATION,
    claimId: CLAIM_ID,
    from,
    to: 'CLOSED',
    actor,
    operationId: OPERATION,
    occurredAt: AT,
  });
  const withdrawable = (status: 'OPEN' | 'EVIDENCE_GATHERING') =>
    claim({ status, version: status === 'OPEN' ? 1 : 2 });

  function runWithdraw(
    current: ClaimAggregate,
    input: Record<string, unknown>,
    stored?: ClaimTransition,
  ) {
    const calls: string[] = [];
    const withdrawn = claim({ status: 'CLOSED', version: current.version + 1 });
    const claims = repository(calls, {
      findTransitionByOperation: () => Promise.resolve(stored),
      load: () => Promise.resolve(withdrawn),
      lock: () => Promise.resolve(current),
      withdraw: () =>
        Promise.resolve({
          claim: withdrawn,
          transition: closedStep(current.status),
        }),
    });
    const run = working(claims);
    return {
      calls,
      run,
      result: createWithdrawClaim(run.deps)
        .handle(TX, withdrawInput(input) as never)
        .catch((error: unknown) => error),
    };
  }

  test('a system actor reads nothing', async () => {
    const { calls, result } = runWithdraw(withdrawable('OPEN'), {
      actor: { type: 'system', id: OPENER.id },
    });
    expect(isAppError(await result) && (await result)).toMatchObject({
      code: RISK_ACTOR_NOT_PERMITTED.code,
    });
    expect(calls).toEqual([]);
  });

  test.each(['OPEN', 'EVIDENCE_GATHERING'] as const)(
    'from %s: one withdraw call, the audit row and CLAIM_CLOSED, in that order',
    async (status) => {
      const current = withdrawable(status);
      const { calls, run, result } = runWithdraw(current, { expectedVersion: current.version });
      expect(await result).toMatchObject({ replayed: false, claim: { status: 'CLOSED' } });
      expect(calls).toEqual(['findTransitionByOperation', 'lock', 'withdraw']);
      expect(run.audits).toEqual(['risk.claim.withdraw']);
      expect(run.events).toEqual(['fixora.trust_risk.claim_closed']);
    },
  );

  test.each(['REVIEW', 'DECISION', 'REMEDIATION', 'CLOSED'] as const)(
    'from %s is CLAIM_TRANSITION_INVALID and nothing is written',
    async (status) => {
      const { calls, run, result } = runWithdraw(claim({ status, version: 1 }), {});
      const error = await result;
      expect(isAppError(error) && [error.code, error.details]).toEqual([
        CLAIM_TRANSITION_INVALID.code,
        { from: status, operation: 'withdraw' },
      ]);
      expect(calls).not.toContain('withdraw');
      expect([run.audits, run.events]).toEqual([[], []]);
    },
  );

  test('a stale version is VERSION_CONFLICT, checked before the state', async () => {
    const { calls, result } = runWithdraw(claim({ status: 'REVIEW', version: 3 }), {
      expectedVersion: 1,
    });
    expect(isAppError(await result) && (await result)).toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(calls).not.toContain('withdraw');
  });

  test.each([['production'], [undefined], [''], ['Production'], ['prod']])(
    'environment %s: the opener is CLAIM_WITHDRAWAL_SEPARATION_REQUIRED and nothing is written',
    async (environment) => {
      const { calls, run, result } = runWithdraw(withdrawable('OPEN'), {
        actor: OPENER,
        environment,
      });
      expect(isAppError(await result) && (await result)).toMatchObject({
        code: CLAIM_WITHDRAWAL_SEPARATION_REQUIRED.code,
      });
      expect(calls).not.toContain('withdraw');
      expect([run.audits, run.events]).toEqual([[], []]);
    },
  );

  test.each(['development', 'staging'] as const)(
    'environment %s: the opener may withdraw',
    async (environment) => {
      const { run, result } = runWithdraw(withdrawable('OPEN'), { actor: OPENER, environment });
      expect(await result).toMatchObject({ replayed: false });
      expect(run.events).toEqual(['fixora.trust_risk.claim_closed']);
    },
  );

  test('a stored withdrawal of the same claim and person is a replay: no lock, no audit, no event', async () => {
    const { calls, run, result } = runWithdraw(
      withdrawable('OPEN'),
      {},
      closedStep('EVIDENCE_GATHERING'),
    );
    expect(await result).toMatchObject({ replayed: true, claim: { status: 'CLOSED' } });
    expect(calls).toEqual(['findTransitionByOperation', 'load']);
    expect([run.audits, run.events]).toEqual([[], []]);
  });

  test.each([
    [
      'a decision step',
      { ...closedStep('OPEN'), to: 'DECISION' as const, from: 'REVIEW' as const },
    ],
    ['a close after remediation', closedStep('REMEDIATION')],
    ['another person', closedStep('OPEN', OPENER)],
    ['another claim', { ...closedStep('OPEN'), claimId: OPERATION }],
  ])('the operation id stored for %s is RISK_WRITE_REJECTED before any lock', async (_l, step) => {
    const { calls, result } = runWithdraw(withdrawable('OPEN'), {}, step);
    expect(isAppError(await result) && (await result)).toMatchObject({
      code: RISK_WRITE_REJECTED.code,
    });
    expect(calls).not.toContain('lock');
  });

  test('review B-m2: CloseClaim with the operation id of a withdrawal is RISK_WRITE_REJECTED, never a replay', async () => {
    for (const from of ['OPEN', 'EVIDENCE_GATHERING'] as const) {
      const calls: string[] = [];
      const claims = repository(calls, {
        findTransitionByOperation: () => Promise.resolve(closedStep(from)),
        load: () => Promise.resolve(claim({ status: 'CLOSED', version: 2 })),
      });
      const error = await createCloseClaim(deps(claims))
        .handle(TX, {
          claimId: CLAIM_ID,
          expectedVersion: 5,
          operationId: OPERATION,
          actor: DECIDER,
        })
        .catch((caught: unknown) => caught);
      expect(isAppError(error) && error.code, from).toBe(RISK_WRITE_REJECTED.code);
      expect(calls, from).toEqual(['findTransitionByOperation']);
    }
  });

  test('review B-m2: CloseClaim with its own stored step is still a replay', async () => {
    const calls: string[] = [];
    const closed = claim({
      status: 'CLOSED',
      version: 6,
      outcome: { code: 'TEST_OUTCOME_A', policyVersionId: VERSION_ID },
    });
    const claims = repository(calls, {
      findTransitionByOperation: () => Promise.resolve(closedStep('REMEDIATION')),
      load: () => Promise.resolve(closed),
    });
    const result = await createCloseClaim(deps(claims)).handle(TX, {
      claimId: CLAIM_ID,
      expectedVersion: 5,
      operationId: OPERATION,
      actor: DECIDER,
    });
    expect(result).toMatchObject({ replayed: true, claim: { status: 'CLOSED' } });
    expect(calls).toEqual(['findTransitionByOperation', 'load']);
  });
});
