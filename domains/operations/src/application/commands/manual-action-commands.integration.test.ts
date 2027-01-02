import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import { type Transaction, createDatabase } from '@fixora/platform-database';
import { SecretValue } from '@fixora/platform-config';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type ManualActionCall,
  type ManualActionKindDeclaration,
  type ManualActionPort,
  type OperationsApplication,
  composeOperationsApplication,
} from '../../contracts/application.js';
import { manualActionRepository } from '../../infrastructure/repositories/manual-action-repository.js';
import { opsCaseRepository } from '../../infrastructure/repositories/ops-case-repository.js';
import {
  appRejection,
  newId,
  testDatabaseUrl,
  useTestDatabase,
} from '../../infrastructure/repositories/operations.test-support.js';

/**
 * FIX-OPS-002 Part 2 against a real PostgreSQL (plan section 10): the three manual-action commands
 * over the composed application, each in one committed transaction as the route runs it, and the
 * execution's call and answer as the route's after-commit step runs them. The ports are fakes that
 * record every call; an owning record is "unchanged" when its fake port recorded no call.
 */
const sink = createMemorySink();
const logger = createLogger({
  identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
  sink,
  level: 'debug',
});

const KINDS: readonly ManualActionKindDeclaration[] = Object.freeze([
  {
    kind: 'TEST_TAKEOVER',
    owningDomain: 'marketplace-fulfillment',
    operation: 'takeOverServiceRequest',
    targetType: 'SERVICE_REQUEST',
    duty: 'STANDARD',
  },
  {
    kind: 'TEST_CONFIRM',
    owningDomain: 'service-execution',
    operation: 'confirmRejectionPath',
    targetType: 'WORK_ORDER',
    duty: 'STANDARD',
  },
  {
    kind: 'TEST_OVERRIDE',
    owningDomain: 'trust-risk',
    operation: 'overrideEligibilityBlock',
    targetType: 'ELIGIBILITY_BLOCK',
    duty: 'ELIGIBILITY_OVERRIDE',
  },
  // FIX-OPS-005 D-7: a second-person duty and a money duty, each with a port
  {
    kind: 'TEST_ROLE_CHANGE',
    owningDomain: 'customer-identity',
    operation: 'assignStaffRole',
    targetType: 'USER',
    duty: 'STAFF_ROLE_CHANGE',
  },
  {
    kind: 'TEST_MONEY',
    owningDomain: 'commerce',
    operation: 'issueRefund',
    targetType: 'PAYMENT',
    duty: 'MONEY',
  },
  // FIX-OPS-006 D-2: a kind whose owning command needs a recorded input
  {
    kind: 'TEST_ASSIGN',
    owningDomain: 'marketplace-fulfillment',
    operation: 'assignTechnician',
    targetType: 'SERVICE_REQUEST',
    duty: 'STANDARD',
    input: { assignee_technician_id: 'uuid', request_version: 'version' },
  },
  {
    kind: 'TEST_NO_PORT',
    owningDomain: 'service-execution',
    operation: 'closeWorkOrder',
    targetType: 'WORK_ORDER',
    duty: 'STANDARD',
  },
]);

type Answer = (call: ManualActionCall) => Promise<unknown>;

describe('FIX-OPS-002 Part 2: manual-action commands', () => {
  const { db, inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  let app: OperationsApplication;
  const calls: { readonly port: string; readonly call: ManualActionCall }[] = [];
  /** What each port answers next; APPLIED by default. */
  const answers = new Map<string, Answer>();
  const clockAt = new Date('2026-12-01T10:00:00.000Z');
  const port =
    (name: string): ManualActionPort =>
    (call) => {
      calls.push({ port: name, call });
      const answer = answers.get(name);
      if (answer !== undefined) return answer(call);
      return Promise.resolve({
        result: 'APPLIED',
        outcomeCode: 'APPLIED',
        executionOperationId: call.idempotencyKey,
      });
    };

  beforeAll(() => {
    const repositoryRoot = findRepositoryRoot(process.cwd());
    if (repositoryRoot === undefined) throw new Error('no repository root');
    app = composeOperationsApplication({
      outbox: createOutbox({ contracts: loadEventContracts({ repositoryRoot }) }),
      database: db(),
      logger,
      escalationReasons: [],
      clock: () => clockAt,
      manualActionKinds: KINDS,
      manualActionPorts: {
        TEST_TAKEOVER: port('TEST_TAKEOVER'),
        TEST_CONFIRM: port('TEST_CONFIRM'),
        TEST_OVERRIDE: port('TEST_OVERRIDE'),
        TEST_ROLE_CHANGE: port('TEST_ROLE_CHANGE'),
        TEST_MONEY: port('TEST_MONEY'),
        TEST_ASSIGN: port('TEST_ASSIGN'),
      },
      manualActionPortTimeoutMs: 200,
    });
  });

  const user = (userId = newId()) => ({ type: 'user' as const, userId });
  const ctx = <T>(fn: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: newId(), request_id: `request-${newId()}` }, fn);
  const run = <T>(work: (tx: Transaction) => Promise<T>) => ctx(() => inTx(work));
  const auditsOf = async (userId: string) => readAuditEvents(db(), { actorId: userId });

  async function openCase(actor = user()) {
    const result = await run((tx) =>
      app.commands.createOpsCase(tx, {
        actor,
        caseId: newId(),
        caseKind: 'DISPATCH',
        subjectType: 'SERVICE_REQUEST',
        subjectId: newId(),
      }),
    );
    return result.data.case;
  }

  async function propose(
    actor = user(),
    overrides: Partial<{ actionKind: string; targetType: string; reasonCode: string }> = {},
  ) {
    const opened = await openCase(actor);
    const result = await run((tx) =>
      app.commands.proposeManualAction(tx, {
        actor,
        caseId: opened.id,
        expectedVersion: opened.version,
        actionId: newId(),
        actionKind: overrides.actionKind ?? 'TEST_TAKEOVER',
        targetType: overrides.targetType ?? 'SERVICE_REQUEST',
        targetId: newId(),
        reasonCode: overrides.reasonCode ?? 'CUSTOMER_REQUEST',
      }),
    );
    return { opened, ...result.data };
  }

  async function authorized(actor = user()) {
    const proposed = await propose(actor);
    const result = await run((tx) =>
      app.commands.authorizeManualAction(tx, {
        actor,
        actionId: proposed.manual_action.id,
        expectedVersion: proposed.manual_action.version,
        signedInRecently: false,
      }),
    );
    return result.data.manual_action;
  }

  async function claim(actor: ReturnType<typeof user>, actionId: string, version: number) {
    return run((tx) =>
      app.commands.executeManualAction(tx, {
        actor,
        actionId,
        expectedVersion: version,
        executionOperationId: newId(),
      }),
    );
  }

  const loadAction = (id: string) => run((tx) => manualActionRepository.loadAction(tx, id));
  const callsFor = (targetId: string) => calls.filter((c) => c.call.targetId === targetId);

  test('ProposeManualAction records the intent PROPOSED, claims the case version and audits it', async () => {
    const actor = user();
    const { opened, manual_action: action, case: after } = await propose(actor);
    expect(action).toMatchObject({
      action_kind: 'TEST_TAKEOVER',
      target_type: 'SERVICE_REQUEST',
      reason_code: 'CUSTOMER_REQUEST',
      state: 'PROPOSED',
      proposed_by_user_id: actor.userId,
      version: 1,
    });
    // D-20: the case version moved with the proposal, its state did not
    expect(after).toMatchObject({ id: opened.id, state: opened.state });
    expect(after.version).toBe(opened.version + 1);
    const rows = (await auditsOf(actor.userId)).filter((r) => r.resource_type === 'manual_action');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: 'operations.manual-action.proposed',
      resource_id: action.id,
    });
    // the audit names the target (the requirement's audit line): its record type and opaque id
    expect(rows[0]?.after_summary).toMatchObject({
      target_type: 'SERVICE_REQUEST',
      target_id: action.target_id,
    });
    const history = await ctx(() => app.queries.getManualActionHistory(opened.id));
    expect(history.manual_actions.map((a) => a.id)).toEqual([action.id]);
  });

  test('a proposal on a case that moved is VERSION_CONFLICT and writes nothing (D-20)', async () => {
    const actor = user();
    const opened = await openCase(actor);
    const error = await appRejection(
      run((tx) =>
        app.commands.proposeManualAction(tx, {
          actor,
          caseId: opened.id,
          expectedVersion: opened.version + 1,
          actionId: newId(),
          actionKind: 'TEST_TAKEOVER',
          targetType: 'SERVICE_REQUEST',
          targetId: newId(),
          reasonCode: 'CUSTOMER_REQUEST',
        }),
      ),
    );
    expect(error.code).toBe('VERSION_CONFLICT');
    expect((await run((tx) => opsCaseRepository.loadCase(tx, opened.id)))?.version).toBe(
      opened.version,
    );
    expect(await ctx(() => app.queries.getManualActionHistory(opened.id))).toMatchObject({
      manual_actions: [],
    });
  });

  test('a kind with no port, an undeclared kind, a wrong record type or no reason is refused, writing nothing (D-22)', async () => {
    const actor = user();
    const opened = await openCase(actor);
    const attempt = (actionKind: string, targetType: string, reasonCode: string) =>
      appRejection(
        run((tx) =>
          app.commands.proposeManualAction(tx, {
            actor,
            caseId: opened.id,
            expectedVersion: opened.version,
            actionId: newId(),
            actionKind,
            targetType,
            targetId: newId(),
            reasonCode,
          }),
        ),
      );
    expect((await attempt('TEST_NO_PORT', 'WORK_ORDER', 'R')).code).toBe(
      'OPERATIONS_MANUAL_ACTION_KIND_UNKNOWN',
    );
    expect((await attempt('NOT_DECLARED', 'WORK_ORDER', 'R')).code).toBe(
      'OPERATIONS_MANUAL_ACTION_KIND_UNKNOWN',
    );
    expect((await attempt('TEST_TAKEOVER', 'WORK_ORDER', 'R')).code).toBe(
      'OPERATIONS_MANUAL_ACTION_TARGET_NOT_ALLOWED',
    );
    expect((await attempt('TEST_TAKEOVER', 'SERVICE_REQUEST', '')).code).toBe(
      'OPERATIONS_MANUAL_ACTION_REASON_REQUIRED',
    );
    expect((await run((tx) => opsCaseRepository.loadCase(tx, opened.id)))?.version).toBe(
      opened.version,
    );
    expect(
      (await auditsOf(actor.userId)).filter((r) => r.resource_type === 'manual_action'),
    ).toEqual([]);
  });

  test('FIX-OPS-006: the input is recorded with the proposal, audited, and is what the claim and the completion send', async () => {
    const actor = user();
    const opened = await openCase(actor);
    const technician = newId();
    const input = { assignee_technician_id: technician, request_version: 4 };
    const proposed = await run((tx) =>
      app.commands.proposeManualAction(tx, {
        actor,
        caseId: opened.id,
        expectedVersion: opened.version,
        actionId: newId(),
        actionKind: 'TEST_ASSIGN',
        targetType: 'SERVICE_REQUEST',
        targetId: newId(),
        reasonCode: 'CUSTOMER_REQUEST',
        recordedInput: input,
      }),
    );
    const action = proposed.data.manual_action;
    expect(action.recorded_input).toEqual(input);
    expect((await loadAction(action.id))?.recordedInput).toEqual(input);
    const audit = (await auditsOf(actor.userId)).find(
      (r) => r.action === 'operations.manual-action.proposed',
    );
    // each field under its own name, so the summary holds identifiers and versions by its keys
    expect(audit?.after_summary).toMatchObject({
      input_assignee_technician_id: technician,
      input_request_version: 4,
    });

    const authorized = await run((tx) =>
      app.commands.authorizeManualAction(tx, {
        actor,
        actionId: action.id,
        expectedVersion: action.version,
        signedInRecently: false,
      }),
    );
    // what the authorizer is shown is what was proposed
    expect(authorized.data.manual_action.recorded_input).toEqual(input);
    const claimed = await claim(actor, action.id, authorized.data.manual_action.version);
    expect(claimed.call.input).toEqual(input);
    expect(await ctx(() => app.completeManualActionExecution(claimed.call))).toBe('SUCCEEDED');
    expect(callsFor(action.target_id).map((c) => c.call.input)).toEqual([input]);
    const history = await ctx(() => app.queries.getManualActionHistory(opened.id));
    expect(history.manual_actions.map((a) => a.recorded_input)).toEqual([input]);
  });

  test('FIX-OPS-006: an input of any other shape than the kind’s is OPERATIONS_REQUEST_INVALID naming input, writing nothing', async () => {
    const actor = user();
    const opened = await openCase(actor);
    const technician = newId();
    const attempt = (actionKind: string, recordedInput: unknown) =>
      appRejection(
        run((tx) =>
          app.commands.proposeManualAction(tx, {
            actor,
            caseId: opened.id,
            expectedVersion: opened.version,
            actionId: newId(),
            actionKind,
            targetType: 'SERVICE_REQUEST',
            targetId: newId(),
            reasonCode: 'CUSTOMER_REQUEST',
            ...(recordedInput === undefined ? {} : { recordedInput }),
          }),
        ),
      );
    for (const [kind, bad] of [
      ['TEST_ASSIGN', undefined],
      ['TEST_ASSIGN', {}],
      ['TEST_ASSIGN', { assignee_technician_id: technician }],
      ['TEST_ASSIGN', { assignee_technician_id: technician, request_version: 4, more: 1 }],
      ['TEST_ASSIGN', { assignee_technician_id: 'x', request_version: 4 }],
      ['TEST_ASSIGN', { assignee_technician_id: technician, request_version: 0 }],
      ['TEST_ASSIGN', { assignee_technician_id: technician, request_version: '4' }],
      ['TEST_ASSIGN', [technician, 4]],
      ['TEST_ASSIGN', null],
      ['TEST_ASSIGN', 'text'],
      ['TEST_TAKEOVER', { assignee_technician_id: technician }],
    ] as const) {
      const error = await attempt(kind, bad);
      expect(error.code, JSON.stringify(bad)).toBe('OPERATIONS_REQUEST_INVALID');
      expect(JSON.stringify(error.details), JSON.stringify(bad)).toContain('input');
    }
    expect((await run((tx) => opsCaseRepository.loadCase(tx, opened.id)))?.version).toBe(
      opened.version,
    );
    expect(
      (await auditsOf(actor.userId)).filter((r) => r.resource_type === 'manual_action'),
    ).toEqual([]);
  });

  test('a port for an undeclared kind, or a port that is not a function, is a composition error', () => {
    const repositoryRoot = findRepositoryRoot(process.cwd());
    if (repositoryRoot === undefined) throw new Error('no repository root');
    const base = {
      outbox: createOutbox({ contracts: loadEventContracts({ repositoryRoot }) }),
      logger,
      escalationReasons: [],
      manualActionKinds: KINDS,
    };
    expect(() =>
      composeOperationsApplication({ ...base, manualActionPorts: { NOT_DECLARED: port('x') } }),
    ).toThrow(TypeError);
    expect(() =>
      composeOperationsApplication({
        ...base,
        manualActionPorts: { TEST_TAKEOVER: 'x' as unknown as ManualActionPort },
      }),
    ).toThrow(TypeError);
  });

  test('AuthorizeManualAction moves PROPOSED to AUTHORIZED under the duty, versioned and audited', async () => {
    const actor = user();
    const proposed = await propose(actor);
    const stale = await appRejection(
      run((tx) =>
        app.commands.authorizeManualAction(tx, {
          actor,
          actionId: proposed.manual_action.id,
          expectedVersion: 2,
          signedInRecently: false,
        }),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    const result = await run((tx) =>
      app.commands.authorizeManualAction(tx, {
        actor,
        actionId: proposed.manual_action.id,
        expectedVersion: 1,
        signedInRecently: false,
      }),
    );
    expect(result.data.manual_action).toMatchObject({
      state: 'AUTHORIZED',
      authorized_by_user_id: actor.userId,
      version: 2,
    });
    const row = (await auditsOf(actor.userId)).find(
      (r) => r.action === 'operations.manual-action.authorized',
    );
    expect(row?.after_summary).toMatchObject({
      basis: 'ONE_PERSON_WITH_REASON',
      state: 'AUTHORIZED',
    });
  });

  test('an eligibility-override duty needs the route to say the sign-in is recent: only an exact true counts', async () => {
    const actor = user();
    const proposed = await propose(actor, {
      actionKind: 'TEST_OVERRIDE',
      targetType: 'ELIGIBILITY_BLOCK',
    });
    for (const signedInRecently of [false, 'true', 1, undefined]) {
      const error = await appRejection(
        run((tx) =>
          app.commands.authorizeManualAction(tx, {
            actor,
            actionId: proposed.manual_action.id,
            expectedVersion: 1,
            signedInRecently,
          }),
        ),
      );
      expect(error.code).toBe('OPERATIONS_FRESH_SIGN_IN_REQUIRED');
    }
    expect((await loadAction(proposed.manual_action.id))?.state).toBe('PROPOSED');
    const result = await run((tx) =>
      app.commands.authorizeManualAction(tx, {
        actor,
        actionId: proposed.manual_action.id,
        expectedVersion: 1,
        signedInRecently: true,
      }),
    );
    expect(result.data.manual_action.state).toBe('AUTHORIZED');
  });

  test('ExecuteManualAction saves EXECUTING before any call; the call goes to the kind’s own port once, and APPLIED is SUCCEEDED', async () => {
    const actor = user();
    const action = await authorized(actor);
    const claimed = await claim(actor, action.id, action.version);
    expect(claimed.data.manual_action.state).toBe('EXECUTING');
    // the claim committed and no port was called yet
    expect(callsFor(action.target_id)).toEqual([]);
    const stored = await loadAction(action.id);
    expect(stored?.state).toBe('EXECUTING');
    expect(stored?.executionOperationId).toBe(claimed.call.idempotencyKey);
    const started = (await auditsOf(actor.userId)).find(
      (r) => r.action === 'operations.manual-action.execution-started',
    );
    expect(started?.after_summary).toMatchObject({
      target_type: 'SERVICE_REQUEST',
      target_id: action.target_id,
    });
    expect(claimed.call).toEqual({
      kind: 'TEST_TAKEOVER',
      owningDomain: 'marketplace-fulfillment',
      operation: 'takeOverServiceRequest',
      targetType: 'SERVICE_REQUEST',
      targetId: action.target_id,
      actorUserId: actor.userId,
      proposedByUserId: stored?.proposedByUserId,
      authorizedByUserId: stored?.authorizedByUserId,
      reasonCode: 'CUSTOMER_REQUEST',
      // a kind that declares no input sends an empty one
      input: {},
      idempotencyKey: stored?.executionOperationId,
    });

    expect(await ctx(() => app.completeManualActionExecution(claimed.call))).toBe('SUCCEEDED');
    expect(callsFor(action.target_id)).toEqual([{ port: 'TEST_TAKEOVER', call: claimed.call }]);
    const done = await loadAction(action.id);
    expect(done).toMatchObject({ state: 'SUCCEEDED', outcomeCode: 'APPLIED' });
    const actions = (await auditsOf(actor.userId))
      .filter((r) => r.resource_type === 'manual_action')
      .map((r) => r.action)
      .sort();
    expect(actions).toEqual([
      'operations.manual-action.authorized',
      'operations.manual-action.execution-started',
      'operations.manual-action.proposed',
      'operations.manual-action.succeeded',
    ]);

    // a second completion of the same call changes nothing and calls nothing
    expect(await ctx(() => app.completeManualActionExecution(claimed.call))).toBe('NOT_EXECUTING');
    expect(callsFor(action.target_id)).toHaveLength(1);
    expect((await loadAction(action.id))?.version).toBe(done?.version);
  });

  test('G-COM-005-62: the owning domain did it while somebody holds the action past the limit: the finish waits and is recorded', async () => {
    const repositoryRoot = findRepositoryRoot(process.cwd());
    if (repositoryRoot === undefined) throw new Error('no repository root');
    const limited = createDatabase({
      lockWaitMs: 200,
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger,
    });
    const actor = user();
    const action = await authorized(actor);
    const claimed = (await claim(actor, action.id, action.version)).call;
    let held: Promise<void> | undefined;
    const waiting = composeOperationsApplication({
      outbox: createOutbox({ contracts: loadEventContracts({ repositoryRoot }) }),
      database: limited,
      logger,
      escalationReasons: [],
      clock: () => clockAt,
      manualActionKinds: KINDS,
      manualActionPorts: {
        TEST_TAKEOVER: async (call) => {
          const taken = Promise.withResolvers<undefined>();
          held = db().transaction(async (tx) => {
            await tx.query('SELECT 1 FROM operations.manual_actions WHERE id = $1 FOR UPDATE', [
              action.id,
            ]);
            taken.resolve(undefined);
            await new Promise((resolve) => setTimeout(resolve, 1000));
          });
          await taken.promise;
          return {
            result: 'APPLIED',
            outcomeCode: 'APPLIED',
            executionOperationId: call.idempotencyKey,
          };
        },
      },
    });
    try {
      expect(await ctx(() => waiting.completeManualActionExecution(claimed))).toBe('SUCCEEDED');
      expect(await loadAction(action.id)).toMatchObject({
        state: 'SUCCEEDED',
        outcomeCode: 'APPLIED',
      });
    } finally {
      await held;
      await limited.close();
    }
  });

  test('the completion calls with the stored claim, not the object it was handed', async () => {
    const actor = user();
    const action = await authorized(actor);
    const claimed = await claim(actor, action.id, action.version);
    const forged = { ...claimed.call, targetId: newId(), reasonCode: 'FORGED' };
    expect(await ctx(() => app.completeManualActionExecution(forged))).toBe('SUCCEEDED');
    expect(callsFor(forged.targetId)).toEqual([]);
    expect(callsFor(action.target_id)).toEqual([{ port: 'TEST_TAKEOVER', call: claimed.call }]);
  });

  test('a second execution of the same action is refused and never calls the port', async () => {
    const actor = user();
    const action = await authorized(actor);
    await claim(actor, action.id, action.version);
    const again = await appRejection(claim(actor, action.id, action.version));
    expect(again.code).toBe('VERSION_CONFLICT');
    const fresh = await loadAction(action.id);
    const moved = await appRejection(claim(actor, action.id, fresh?.version ?? 0));
    expect(moved.code).toBe('OPERATIONS_MANUAL_ACTION_MOVE_NOT_ALLOWED');
    expect(callsFor(action.target_id)).toEqual([]);
  });

  test('a port refusal leaves the action REJECTED with the owning code, and the owning record unchanged', async () => {
    const actor = user();
    const action = await authorized(actor);
    answers.set('TEST_TAKEOVER', (call) =>
      Promise.resolve({
        result: 'REFUSED',
        outcomeCode: 'FULFILLMENT_TRANSITION_NOT_ALLOWED',
        executionOperationId: call.idempotencyKey,
      }),
    );
    try {
      const claimed = await claim(actor, action.id, action.version);
      expect(await ctx(() => app.completeManualActionExecution(claimed.call))).toBe('REJECTED');
    } finally {
      answers.delete('TEST_TAKEOVER');
    }
    expect(await loadAction(action.id)).toMatchObject({
      state: 'REJECTED',
      outcomeCode: 'FULFILLMENT_TRANSITION_NOT_ALLOWED',
    });
    // one call, the refused one: no retry, no compensation (FIX-OPS-003 D-10)
    expect(callsFor(action.target_id)).toHaveLength(1);
  });

  test('a FAILED answer is FAILED; nothing follows it', async () => {
    const actor = user();
    const action = await authorized(actor);
    answers.set('TEST_TAKEOVER', (call) =>
      Promise.resolve({
        result: 'FAILED',
        outcomeCode: 'OWNING_FAILED',
        executionOperationId: call.idempotencyKey,
      }),
    );
    try {
      const claimed = await claim(actor, action.id, action.version);
      expect(await ctx(() => app.completeManualActionExecution(claimed.call))).toBe('FAILED');
    } finally {
      answers.delete('TEST_TAKEOVER');
    }
    expect((await loadAction(action.id))?.state).toBe('FAILED');
    expect(callsFor(action.target_id)).toHaveLength(1);
  });

  test('a port timeout, a thrown error or an answer of unknown shape leaves the action EXECUTING', async () => {
    const actor = user();
    const cases: readonly Answer[] = [
      () => new Promise(() => undefined), // never answers: the 200 ms timeout
      () => Promise.reject(new Error('connection reset')),
      () => Promise.resolve(undefined),
      () => Promise.resolve({ result: 'APPLIED', outcomeCode: 'APPLIED' }),
      () =>
        Promise.resolve({
          result: 'APPLIED',
          outcomeCode: 'APPLIED',
          executionOperationId: newId(),
        }),
      (call) =>
        Promise.resolve({
          result: 'MAYBE',
          outcomeCode: 'APPLIED',
          executionOperationId: call.idempotencyKey,
        }),
    ];
    for (const answer of cases) {
      const action = await authorized(actor);
      answers.set('TEST_TAKEOVER', answer);
      try {
        const claimed = await claim(actor, action.id, action.version);
        expect(await ctx(() => app.completeManualActionExecution(claimed.call))).toBe(
          'AWAITING_RECONCILIATION',
        );
      } finally {
        answers.delete('TEST_TAKEOVER');
      }
      const stored = await loadAction(action.id);
      expect(stored).toMatchObject({ state: 'EXECUTING', outcomeCode: null, finishedAt: null });
    }
    expect(
      sink.records.some((r) => r.message === 'operations manual action awaits reconciliation'),
    ).toBe(true);
  });

  test('a kind calls only its own port', async () => {
    const actor = user();
    const proposed = await propose(actor, { actionKind: 'TEST_CONFIRM', targetType: 'WORK_ORDER' });
    const ok = await run((tx) =>
      app.commands.authorizeManualAction(tx, {
        actor,
        actionId: proposed.manual_action.id,
        expectedVersion: 1,
        signedInRecently: false,
      }),
    );
    const claimed = await claim(actor, ok.data.manual_action.id, ok.data.manual_action.version);
    await ctx(() => app.completeManualActionExecution(claimed.call));
    expect(callsFor(proposed.manual_action.target_id).map((c) => c.port)).toEqual(['TEST_CONFIRM']);
  });

  test('an action whose case was resolved cannot be authorized or executed (FIX-OPS-003 D-14)', async () => {
    const actor = user();
    const proposed = await propose(actor);
    // take the case and resolve it
    const assigned = await run((tx) =>
      app.commands.assignOpsCase(tx, {
        actor,
        caseId: proposed.case.id,
        expectedVersion: proposed.case.version,
        assignmentId: newId(),
        assigneeUserId: actor.userId,
      }),
    );
    await run((tx) =>
      app.commands.resolveOpsCase(tx, {
        actor,
        caseId: proposed.case.id,
        expectedVersion: assigned.data.case.version,
      }),
    );
    const error = await appRejection(
      run((tx) =>
        app.commands.authorizeManualAction(tx, {
          actor,
          actionId: proposed.manual_action.id,
          expectedVersion: 1,
          signedInRecently: false,
        }),
      ),
    );
    expect(error.code).toBe('OPERATIONS_MANUAL_ACTION_CASE_NOT_OPEN');
    expect((await loadAction(proposed.manual_action.id))?.state).toBe('PROPOSED');
  });

  test('an unknown action is OPERATIONS_MANUAL_ACTION_NOT_FOUND; malformed fields are OPERATIONS_REQUEST_INVALID', async () => {
    const actor = user();
    expect(
      (
        await appRejection(
          run((tx) =>
            app.commands.authorizeManualAction(tx, {
              actor,
              actionId: newId(),
              expectedVersion: 1,
              signedInRecently: false,
            }),
          ),
        )
      ).code,
    ).toBe('OPERATIONS_MANUAL_ACTION_NOT_FOUND');
    const invalid = await appRejection(
      run((tx) =>
        app.commands.executeManualAction(tx, {
          actor,
          actionId: 'x',
          expectedVersion: 0,
          executionOperationId: 'y',
        }),
      ),
    );
    expect(invalid.code).toBe('OPERATIONS_REQUEST_INVALID');
    expect(invalid.details).toEqual({
      fields: ['execution_operation_id', 'expected_version', 'manual_action_id'],
    });
  });

  // ---- FIX-OPS-005 D-7: the invariant battery (specification section 6, OD-W8-04) ------------------

  /**
   * What a refused step could have written (review M3): the action and its case, every audit row of
   * the actors, and every outbox row of the action and of its case.
   */
  const traceOf = async (actionId: string, actorIds: readonly string[]) => {
    const row = await loadAction(actionId);
    const served =
      row?.opsCaseId === null || row?.opsCaseId === undefined
        ? undefined
        : await run((tx) => opsCaseRepository.loadCase(tx, row.opsCaseId ?? ''));
    const audits: string[] = [];
    for (const id of actorIds) {
      for (const r of await auditsOf(id)) audits.push(`${r.action}:${r.resource_id ?? ''}`);
    }
    const outbox: string[] = [];
    for (const id of [actionId, row?.opsCaseId ?? '']) {
      if (id === '') continue;
      for (const e of await readOutboxEvents(db(), { aggregateId: id })) outbox.push(e.event_type);
    }
    return JSON.stringify({
      action: [row?.state, row?.version],
      case: [served?.state, served?.version],
      audits: audits.sort(),
      outbox: outbox.sort(),
    });
  };

  test('FIX-OPS-005 invariant 3 (OD-W8-04): a second-person duty cannot be authorized by its proposer; refused with its code, nothing written; another person can', async () => {
    const proposer = user();
    const proposed = await propose(proposer, {
      actionKind: 'TEST_ROLE_CHANGE',
      targetType: 'USER',
    });
    const id = proposed.manual_action.id;
    const before = await traceOf(id, [proposer.userId]);
    await expect(
      run((tx) =>
        app.commands.authorizeManualAction(tx, {
          actor: proposer,
          actionId: id,
          expectedVersion: proposed.manual_action.version,
          signedInRecently: true,
        }),
      ),
    ).rejects.toMatchObject({ code: 'OPERATIONS_SECOND_PERSON_REQUIRED' });
    expect(await traceOf(id, [proposer.userId])).toBe(before);
    const second = user();
    const done = await run((tx) =>
      app.commands.authorizeManualAction(tx, {
        actor: second,
        actionId: id,
        expectedVersion: proposed.manual_action.version,
        signedInRecently: true,
      }),
    );
    expect(done.data.manual_action).toMatchObject({
      state: 'AUTHORIZED',
      authorized_by_user_id: second.userId,
    });
  });

  test('FIX-OPS-005 (OD-W8-04): money with no named amount is refused to everyone, nothing written', async () => {
    const proposer = user();
    const proposed = await propose(proposer, { actionKind: 'TEST_MONEY', targetType: 'PAYMENT' });
    const id = proposed.manual_action.id;
    const other = user();
    const before = await traceOf(id, [proposer.userId, other.userId]);
    for (const actor of [proposer, other]) {
      await expect(
        run((tx) =>
          app.commands.authorizeManualAction(tx, {
            actor,
            actionId: id,
            expectedVersion: proposed.manual_action.version,
            signedInRecently: true,
          }),
        ),
      ).rejects.toMatchObject({ code: 'OPERATIONS_MONEY_AMOUNT_UNNAMED' });
    }
    expect(await traceOf(id, [proposer.userId, other.userId])).toBe(before);
  });

  test('FIX-OPS-005 invariant 6: an action that was never authorized cannot be executed; refused, never calls, nothing written', async () => {
    const actor = user();
    const proposed = await propose(actor);
    const id = proposed.manual_action.id;
    const before = await traceOf(id, [actor.userId]);
    await expect(claim(actor, id, proposed.manual_action.version)).rejects.toMatchObject({
      code: 'OPERATIONS_MANUAL_ACTION_MOVE_NOT_ALLOWED',
    });
    expect(callsFor(proposed.manual_action.target_id)).toEqual([]);
    expect(await traceOf(id, [actor.userId])).toBe(before);
  });

  // FIX-OPS-004 Part C (plan D-26 to D-28): the three manual-action events --------------------------

  const eventsOf = async (actionId: string) =>
    (await readOutboxEvents(db(), { aggregateId: actionId })).map((e) => ({
      type: e.event_type,
      actor: e.actor_id,
      payload: e.payload_json as Record<string, unknown>,
    }));

  test('Part C D-26: a proposal appends MANUAL_ACTION_PROPOSED with it; authorizing and claiming append nothing', async () => {
    const actor = user();
    const { manual_action: action, case: served } = await propose(actor);
    expect(await eventsOf(action.id)).toEqual([
      {
        type: 'fixora.operations.manual_action_proposed',
        actor: actor.userId,
        payload: {
          manual_action_id: action.id,
          ops_case_id: served.id,
          action_kind: 'TEST_TAKEOVER',
          target_type: 'SERVICE_REQUEST',
          target_id: action.target_id,
          reason_code: 'CUSTOMER_REQUEST',
          state: 'PROPOSED',
          action_version: 1,
          case_version: served.version,
        },
      },
    ]);
    const authorizedAction = await run((tx) =>
      app.commands.authorizeManualAction(tx, {
        actor,
        actionId: action.id,
        expectedVersion: action.version,
        signedInRecently: false,
      }),
    );
    await claim(actor, action.id, authorizedAction.data.manual_action.version);
    expect((await eventsOf(action.id)).map((e) => e.type)).toEqual([
      'fixora.operations.manual_action_proposed',
    ]);
  });

  test('Part C D-27: APPLIED appends MANUAL_ACTION_EXECUTED; REFUSED and FAILED append MANUAL_ACTION_FAILED naming the state; no answer appends nothing', async () => {
    const finish = async (answer: Answer | undefined) => {
      const actor = user();
      const action = await authorized(actor);
      if (answer !== undefined) answers.set('TEST_TAKEOVER', answer);
      try {
        const claimed = await claim(actor, action.id, action.version);
        await ctx(() => app.completeManualActionExecution(claimed.call));
        const stored = await loadAction(action.id);
        const events = await eventsOf(action.id);
        return { actor, stored, events, operation: claimed.call.idempotencyKey };
      } finally {
        answers.delete('TEST_TAKEOVER');
      }
    };
    const applied = await finish(undefined);
    expect(applied.events.map((e) => e.type)).toEqual([
      'fixora.operations.manual_action_proposed',
      'fixora.operations.manual_action_executed',
    ]);
    expect(applied.events[1]).toMatchObject({
      actor: applied.actor.userId,
      payload: {
        state: 'SUCCEEDED',
        outcome_code: 'APPLIED',
        execution_operation_id: applied.operation,
        action_version: applied.stored?.version,
      },
    });
    for (const [result, state] of [
      ['REFUSED', 'REJECTED'],
      ['FAILED', 'FAILED'],
    ] as const) {
      const ended = await finish((call) =>
        Promise.resolve({
          result,
          outcomeCode: 'OWNING_CODE',
          executionOperationId: call.idempotencyKey,
        }),
      );
      expect(ended.stored?.state).toBe(state);
      expect(ended.events.map((e) => e.type)).toEqual([
        'fixora.operations.manual_action_proposed',
        'fixora.operations.manual_action_failed',
      ]);
      expect(ended.events[1]?.payload).toMatchObject({ state, outcome_code: 'OWNING_CODE' });
    }
    const unanswered = await finish(() => Promise.resolve(undefined));
    expect(unanswered.stored?.state).toBe('EXECUTING');
    expect(unanswered.events.map((e) => e.type)).toEqual([
      'fixora.operations.manual_action_proposed',
    ]);
  });

  test('Part C atomicity: an outbox that refuses the event rolls back the proposal and the recorded finish', async () => {
    const repositoryRoot = findRepositoryRoot(process.cwd());
    if (repositoryRoot === undefined) throw new Error('no repository root');
    const real = createOutbox({ contracts: loadEventContracts({ repositoryRoot }) });
    let refuse = '';
    const refusing = {
      append: (tx: Transaction, input: Parameters<typeof real.append>[1]) =>
        input.event_type === refuse
          ? Promise.reject(new Error('outbox refused'))
          : real.append(tx, input),
    };
    const broken = composeOperationsApplication({
      outbox: refusing,
      database: db(),
      logger,
      escalationReasons: [],
      clock: () => clockAt,
      manualActionKinds: KINDS,
      manualActionPorts: { TEST_TAKEOVER: port('TEST_TAKEOVER') },
      manualActionPortTimeoutMs: 200,
    });
    const actor = user();
    const opened = await openCase(actor);
    const id = newId();
    refuse = 'fixora.operations.manual_action_proposed';
    await expect(
      run((tx) =>
        broken.commands.proposeManualAction(tx, {
          actor,
          caseId: opened.id,
          expectedVersion: opened.version,
          actionId: id,
          actionKind: 'TEST_TAKEOVER',
          targetType: 'SERVICE_REQUEST',
          targetId: newId(),
          reasonCode: 'CUSTOMER_REQUEST',
        }),
      ),
    ).rejects.toThrow();
    expect(await loadAction(id)).toBeUndefined();
    const unchanged = await run((tx) => opsCaseRepository.loadCase(tx, opened.id));
    expect(unchanged?.version).toBe(opened.version);
    expect(
      (await auditsOf(actor.userId)).filter((r) => r.resource_type === 'manual_action'),
    ).toEqual([]);

    // the finish: the answer is not recorded, the action stays EXECUTING for a person
    refuse = 'fixora.operations.manual_action_executed';
    const action = await authorized(actor);
    const claimed = await claim(actor, action.id, action.version);
    expect(await ctx(() => broken.completeManualActionExecution(claimed.call))).toBe(
      'AWAITING_RECONCILIATION',
    );
    expect((await loadAction(action.id))?.state).toBe('EXECUTING');
    expect((await eventsOf(action.id)).map((e) => e.type)).toEqual([
      'fixora.operations.manual_action_proposed',
    ]);
    // the finish's audit row rolled back with it, and the port was called once
    expect(
      (await auditsOf(actor.userId))
        .filter((r) => r.resource_id === action.id)
        .map((r) => r.action)
        .sort(),
    ).toEqual([
      'operations.manual-action.authorized',
      'operations.manual-action.execution-started',
      'operations.manual-action.proposed',
    ]);
    expect(callsFor(action.target_id)).toHaveLength(1);

    // the failed path rolls back the same way
    refuse = 'fixora.operations.manual_action_failed';
    const refused = await authorized(actor);
    answers.set('TEST_TAKEOVER', (call) =>
      Promise.resolve({
        result: 'REFUSED',
        outcomeCode: 'OWNING_CODE',
        executionOperationId: call.idempotencyKey,
      }),
    );
    try {
      const again = await claim(actor, refused.id, refused.version);
      expect(await ctx(() => broken.completeManualActionExecution(again.call))).toBe(
        'AWAITING_RECONCILIATION',
      );
    } finally {
      answers.delete('TEST_TAKEOVER');
    }
    expect((await loadAction(refused.id))?.state).toBe('EXECUTING');
    expect(callsFor(refused.target_id)).toHaveLength(1);
  });
});
