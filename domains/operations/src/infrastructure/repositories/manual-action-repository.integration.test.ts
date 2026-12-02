import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { ManualAction, ManualActionChange } from '../../domain/aggregates/model.js';
import { manualActionRepository as repo } from './manual-action-repository.js';
import { opsCaseRepository } from './ops-case-repository.js';
import {
  appRejection,
  at,
  createCase,
  later,
  newId,
  proposeAction,
  refusal,
  useTestDatabase,
} from './operations.test-support.js';

/**
 * AC-2 of FIX-OPS-001 for the ManualAction aggregate (decision D-8; invariants 2 and 3; OD-W8-04,
 * OD-W8-17) against a real PostgreSQL: a proposal round-trips; each later step is written once and
 * never cleared; the schema refuses a state whose steps are missing and an execution without an
 * authorization; an ambiguous answer may stay EXECUTING; the execution operation id is unique; the
 * save is a compare-and-set; nothing is deleted.
 */

/** The change that keeps every step of the action as it is. */
const unchanged = (action: ManualAction): ManualActionChange => ({
  id: action.id,
  version: action.version,
  state: action.state,
  authorizedByUserId: action.authorizedByUserId,
  authorizedAt: action.authorizedAt,
  executionOperationId: action.executionOperationId,
  executionStartedAt: action.executionStartedAt,
  outcomeCode: action.outcomeCode,
  finishedAt: action.finishedAt,
});

describe('FIX-OPS-001 AC-2: the ManualAction repository', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });

  /** An action taken to AUTHORIZED, then EXECUTING, as the drawn machine goes. */
  const executing = async (): Promise<ManualAction> => {
    const proposed = await inTx((tx) => proposeAction(tx));
    const authorized = await inTx((tx) =>
      repo.saveAction(tx, {
        ...unchanged(proposed),
        state: 'AUTHORIZED',
        authorizedByUserId: newId(),
        authorizedAt: later(1),
      }),
    );
    return inTx((tx) =>
      repo.saveAction(tx, {
        ...unchanged(authorized),
        state: 'EXECUTING',
        executionOperationId: newId(),
        executionStartedAt: later(2),
      }),
    );
  };

  test('a proposal round-trips PROPOSED at version 1 with what, on what, why and by whom', async () => {
    const opsCase = await inTx((tx) => createCase(tx));
    const proposer = newId();
    const proposed = await inTx((tx) =>
      proposeAction(tx, { opsCaseId: opsCase.id, proposedByUserId: proposer }),
    );
    expect(proposed).toMatchObject({
      opsCaseId: opsCase.id,
      actionKind: 'DISPATCH_TAKEOVER',
      targetType: 'SERVICE_REQUEST',
      reasonCode: 'NO_TECHNICIAN_MATCHED',
      proposedByUserId: proposer,
      proposedAt: at,
      state: 'PROPOSED',
      authorizedByUserId: null,
      executionOperationId: null,
      outcomeCode: null,
      finishedAt: null,
      version: 1,
    });
    expect(await inTx((tx) => repo.loadAction(tx, proposed.id))).toEqual(proposed);
    expect(await inTx((tx) => repo.listActionsForCase(tx, opsCase.id))).toEqual([proposed]);
    expect(
      await inTx((tx) => repo.listActionsForTarget(tx, 'SERVICE_REQUEST', proposed.targetId)),
    ).toEqual([proposed]);
    // a case's version is not touched by its manual actions (D-1)
    expect((await inTx((tx) => opsCaseRepository.loadCase(tx, opsCase.id)))?.version).toBe(1);
  });

  test('the drawn path PROPOSED -> AUTHORIZED -> EXECUTING -> SUCCEEDED is saved step by step; a stale save is VERSION_CONFLICT', async () => {
    const action = await executing();
    expect(action).toMatchObject({ state: 'EXECUTING', version: 3, finishedAt: null });
    expect(
      await inTx((tx) =>
        repo.findActionByExecutionOperation(tx, action.executionOperationId ?? ''),
      ),
    ).toEqual(action);
    const done = await inTx((tx) =>
      repo.saveAction(tx, {
        ...unchanged(action),
        state: 'SUCCEEDED',
        outcomeCode: 'APPLIED',
        finishedAt: later(3),
      }),
    );
    expect(done).toMatchObject({ state: 'SUCCEEDED', outcomeCode: 'APPLIED', version: 4 });
    const stale = await appRejection(
      inTx((tx) => repo.saveAction(tx, { ...unchanged(done), version: 3 })),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    const missing = await appRejection(
      inTx((tx) => repo.saveAction(tx, { ...unchanged(done), id: newId() })),
    );
    expect(missing.code).toBe('OPERATIONS_MANUAL_ACTION_NOT_FOUND');
  });

  test('an ambiguous answer may stay EXECUTING: nothing forces a finish (OD-W8-17)', async () => {
    const action = await executing();
    const kept = await inTx((tx) => repo.saveAction(tx, unchanged(action)));
    expect(kept).toMatchObject({ state: 'EXECUTING', finishedAt: null, version: 4 });
  });

  test('the proposer may also authorize: the second-person rule is FIX-OPS-003s, by kind (OD-W8-04)', async () => {
    const proposer = newId();
    const proposed = await inTx((tx) => proposeAction(tx, { proposedByUserId: proposer }));
    const authorized = await inTx((tx) =>
      repo.saveAction(tx, {
        ...unchanged(proposed),
        state: 'AUTHORIZED',
        authorizedByUserId: proposer,
        authorizedAt: later(1),
      }),
    );
    expect(authorized.authorizedByUserId).toBe(proposer);
  });

  test('a state without its steps is refused: no execution without an authorization, no finish without an execution (D-8)', async () => {
    const proposed = await inTx((tx) => proposeAction(tx));
    const attempt = (change: Partial<ManualActionChange>) =>
      refusal(inTx((tx) => repo.saveAction(tx, { ...unchanged(proposed), ...change })));
    // execution without authorization
    expect(
      (
        await attempt({
          state: 'EXECUTING',
          executionOperationId: newId(),
          executionStartedAt: later(2),
        })
      ).constraint,
    ).toBe('manual_actions_execution_check');
    // AUTHORIZED with no authorization
    expect((await attempt({ state: 'AUTHORIZED' })).constraint).toBe(
      'manual_actions_state_steps_check',
    );
    // PROPOSED with an authorization already written
    expect(
      (await attempt({ authorizedByUserId: newId(), authorizedAt: later(1) })).constraint,
    ).toBe('manual_actions_state_steps_check');
    // SUCCEEDED and FAILED with no execution, though authorized and finished
    for (const state of ['SUCCEEDED', 'FAILED'] as const) {
      expect(
        (
          await attempt({
            state,
            authorizedByUserId: newId(),
            authorizedAt: later(1),
            finishedAt: later(3),
          })
        ).constraint,
        state,
      ).toBe('manual_actions_state_steps_check');
    }
    // a finish on a state that has none yet: PROPOSED, AUTHORIZED and EXECUTING are unfinished
    expect((await attempt({ finishedAt: later(3) })).constraint).toBe(
      'manual_actions_state_steps_check',
    );
    expect(
      (
        await attempt({
          state: 'AUTHORIZED',
          authorizedByUserId: newId(),
          authorizedAt: later(1),
          finishedAt: later(3),
        })
      ).constraint,
    ).toBe('manual_actions_state_steps_check');
    expect(
      (
        await attempt({
          state: 'EXECUTING',
          authorizedByUserId: newId(),
          authorizedAt: later(1),
          executionOperationId: newId(),
          executionStartedAt: later(2),
          finishedAt: later(3),
        })
      ).constraint,
    ).toBe('manual_actions_state_steps_check');
    // an unknown state is refused by the repository before any statement, and by the state CHECK
    await expect(
      inTx((tx) => repo.saveAction(tx, { ...unchanged(proposed), state: 'CANCELLED' as never })),
    ).rejects.toThrow(TypeError);
    const unknown = await refusal(
      inTx((tx) =>
        tx.query("UPDATE operations.manual_actions SET state = 'CANCELLED' WHERE id = $1", [
          proposed.id,
        ]),
      ),
    );
    expect(unknown.constraint).toBe('manual_actions_state_check');
  });

  test('FAILED needs a finish; REJECTED needs a finish and may come with or without an earlier step', async () => {
    const action = await executing();
    const unfinished = await refusal(
      inTx((tx) => repo.saveAction(tx, { ...unchanged(action), state: 'FAILED' })),
    );
    expect(unfinished.constraint).toBe('manual_actions_state_steps_check');
    const failed = await inTx((tx) =>
      repo.saveAction(tx, {
        ...unchanged(action),
        state: 'FAILED',
        outcomeCode: 'OWNER_REFUSED',
        finishedAt: later(4),
      }),
    );
    expect(failed.state).toBe('FAILED');
    const proposed = await inTx((tx) => proposeAction(tx));
    const rejected = await inTx((tx) =>
      repo.saveAction(tx, { ...unchanged(proposed), state: 'REJECTED', finishedAt: later(1) }),
    );
    expect(rejected).toMatchObject({ state: 'REJECTED', authorizedAt: null });
    const another = await inTx((tx) => proposeAction(tx));
    const noFinish = await refusal(
      inTx((tx) => repo.saveAction(tx, { ...unchanged(another), state: 'REJECTED' })),
    );
    expect(noFinish.constraint).toBe('manual_actions_state_steps_check');
  });

  test('every step is written once: a written step is never changed or cleared, and a finished action keeps its state and outcome', async () => {
    const action = await executing();
    const attempt = (change: Partial<ManualActionChange>, base: ManualAction = action) =>
      refusal(inTx((tx) => repo.saveAction(tx, { ...unchanged(base), ...change })));
    for (const change of [
      { authorizedByUserId: newId() },
      { authorizedAt: later(1.5) },
      { executionOperationId: newId() },
      { executionStartedAt: later(2.5) },
    ]) {
      expect(await attempt(change), JSON.stringify(Object.keys(change))).toEqual({
        code: 'OPERATIONS_WRITE_CONFLICT',
        constraint: 'manual_actions_steps_fixed',
      });
    }
    // clearing the authorization and the execution to go back to PROPOSED
    expect(
      (
        await attempt({
          state: 'PROPOSED',
          authorizedByUserId: null,
          authorizedAt: null,
          executionOperationId: null,
          executionStartedAt: null,
        })
      ).constraint,
    ).toBe('manual_actions_steps_fixed');
    const done = await inTx((tx) =>
      repo.saveAction(tx, {
        ...unchanged(action),
        state: 'SUCCEEDED',
        outcomeCode: 'APPLIED',
        finishedAt: later(3),
      }),
    );
    for (const change of [
      { state: 'FAILED' as const },
      { outcomeCode: 'OTHER' },
      { outcomeCode: null },
      { finishedAt: later(4) },
    ]) {
      expect((await attempt(change, done)).constraint, JSON.stringify(change)).toBe(
        'manual_actions_steps_fixed',
      );
    }
    const loaded = await inTx((tx) => repo.loadAction(tx, action.id));
    expect(loaded).toEqual(done);
  });

  test('what is proposed, on what, why and by whom is fixed', async () => {
    const opsCase = await inTx((tx) => createCase(tx));
    const proposed = await inTx((tx) => proposeAction(tx, { opsCaseId: opsCase.id }));
    for (const set of [
      "action_kind = 'OTHER_KIND'",
      "target_type = 'WORK_ORDER'",
      'target_id = gen_random_uuid()',
      "reason_code = 'OTHER_REASON'",
      'proposed_by_user_id = gen_random_uuid()',
      "proposed_at = proposed_at - interval '1 minute'",
      'ops_case_id = NULL',
      // FIX-OPS-006 D-1: the recorded input is part of what was proposed
      `recorded_input = '{"assignee_technician_id": "00000000-0000-4000-8000-000000000001"}'`,
    ]) {
      const refused = await refusal(
        inTx((tx) =>
          tx.query(`UPDATE operations.manual_actions SET ${set} WHERE id = $1`, [proposed.id]),
        ),
      );
      expect(refused.constraint, set).toBe('manual_actions_identity_fixed');
    }
  });

  test('FIX-OPS-006: the recorded input round-trips, is `{}` when none is given, and is a bounded object', async () => {
    const opsCase = await inTx((tx) => createCase(tx));
    const none = await inTx((tx) => proposeAction(tx, { opsCaseId: opsCase.id }));
    expect(none.recordedInput).toEqual({});
    const input = { assignee_technician_id: newId(), credential_version: 3 };
    const withInput = await inTx((tx) =>
      proposeAction(tx, { opsCaseId: opsCase.id, recordedInput: input }),
    );
    expect(withInput.recordedInput).toEqual(input);
    expect((await inTx((tx) => repo.loadAction(tx, withInput.id)))?.recordedInput).toEqual(input);
    // both were proposed at one instant, so the list's order between them is by id: compare by id
    const listed = await inTx((tx) => repo.listActionsForCase(tx, opsCase.id));
    expect(new Map(listed.map((a) => [a.id, a.recordedInput]))).toEqual(
      new Map<string, unknown>([
        [none.id, {}],
        [withInput.id, input],
      ]),
    );
    // a later step keeps it
    const authorized = await inTx((tx) =>
      repo.saveAction(tx, {
        ...unchanged(withInput),
        state: 'AUTHORIZED',
        authorizedByUserId: newId(),
        authorizedAt: later(1),
      }),
    );
    expect(authorized.recordedInput).toEqual(input);

    // the table holds an object, and bounds it: an array, a scalar and an oversized object are refused
    for (const value of ['[1]', '"text"', '1', JSON.stringify({ a: 'x'.repeat(2100) })]) {
      const refused = await refusal(
        inTx((tx) =>
          tx.query(
            `INSERT INTO operations.manual_actions (ops_case_id, action_kind, target_type, target_id, reason_code, proposed_by_user_id, proposed_at, recorded_input)
             VALUES ($1, 'DISPATCH_TAKEOVER', 'SERVICE_REQUEST', gen_random_uuid(), 'R', gen_random_uuid(), now(), $2::jsonb)`,
            [opsCase.id, value],
          ),
        ),
      );
      expect(refused.constraint, value).toBe('manual_actions_recorded_input_check');
    }
  });

  test('step instants are finite and ordered; an outcome needs a finish (D-8)', async () => {
    const proposed = await inTx((tx) => proposeAction(tx));
    const attempt = (change: Partial<ManualActionChange>) =>
      refusal(inTx((tx) => repo.saveAction(tx, { ...unchanged(proposed), ...change })));
    expect(
      (
        await attempt({
          state: 'AUTHORIZED',
          authorizedByUserId: newId(),
          authorizedAt: later(-1),
        })
      ).constraint,
    ).toBe('manual_actions_authorization_check');
    expect(
      (await attempt({ state: 'AUTHORIZED', authorizedByUserId: newId(), authorizedAt: null }))
        .constraint,
    ).toBe('manual_actions_authorization_check');
    expect(
      (
        await attempt({
          state: 'EXECUTING',
          authorizedByUserId: newId(),
          authorizedAt: later(2),
          executionOperationId: newId(),
          executionStartedAt: later(1),
        })
      ).constraint,
    ).toBe('manual_actions_execution_check');
    expect(
      (
        await attempt({
          state: 'EXECUTING',
          authorizedByUserId: newId(),
          authorizedAt: later(1),
          executionOperationId: newId(),
          executionStartedAt: null,
        })
      ).constraint,
    ).toBe('manual_actions_execution_check');
    expect(
      (
        await attempt({
          state: 'SUCCEEDED',
          authorizedByUserId: newId(),
          authorizedAt: later(1),
          executionOperationId: newId(),
          executionStartedAt: later(3),
          finishedAt: later(2),
        })
      ).constraint,
    ).toBe('manual_actions_finish_check');
    expect((await attempt({ outcomeCode: 'APPLIED' })).constraint).toBe(
      'manual_actions_finish_check',
    );
    const infinite = await refusal(
      inTx((tx) =>
        tx.query(
          `INSERT INTO operations.manual_actions (action_kind, target_type, target_id, reason_code,
             proposed_by_user_id, proposed_at)
           VALUES ('K', 'T', gen_random_uuid(), 'R', gen_random_uuid(), 'infinity')`,
        ),
      ),
    );
    expect(infinite.constraint).toBe('manual_actions_proposed_at_check');
  });

  test('one execution operation id names one action (OD-W8-17)', async () => {
    const action = await executing();
    const other = await inTx((tx) => proposeAction(tx));
    const authorized = await inTx((tx) =>
      repo.saveAction(tx, {
        ...unchanged(other),
        state: 'AUTHORIZED',
        authorizedByUserId: newId(),
        authorizedAt: later(1),
      }),
    );
    const reused = await refusal(
      inTx((tx) =>
        repo.saveAction(tx, {
          ...unchanged(authorized),
          state: 'EXECUTING',
          executionOperationId: action.executionOperationId,
          executionStartedAt: later(2),
        }),
      ),
    );
    expect(reused).toEqual({
      code: 'OPERATIONS_WRITE_CONFLICT',
      constraint: 'manual_actions_execution_operation_key',
    });
  });

  test('a manual action is never deleted (D-12)', async () => {
    const proposed = await inTx((tx) => proposeAction(tx));
    const refused = await refusal(
      inTx((tx) => tx.query('DELETE FROM operations.manual_actions WHERE id = $1', [proposed.id])),
    );
    expect(refused.constraint).toBe('manual_actions_no_delete');
  });
});
