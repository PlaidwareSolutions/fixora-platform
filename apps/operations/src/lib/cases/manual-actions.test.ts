import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { OpsCaseViewResponse, OpsManualActionView } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  OPS_ACTION_AUTHORIZE_PERMISSION,
  OPS_ACTION_EXECUTE_PERMISSION,
  OPS_ACTION_PROPOSE_PERMISSION,
} from '../access';
import {
  ACTION_STATE_TEXT,
  actionStateText,
  MANUAL_ACTION_KINDS,
  actionOffer,
  isRecordId,
  kindEntry,
  outcomeNextStep,
  proposableKinds,
  recordedInputOf,
  recordedInputText,
  typedFieldOk,
} from './manual-actions';
import {
  CREDENTIAL_REJECTION_REASONS,
  DISPATCH_ESCALATION_REASONS,
  type ReasonOption,
  TAKEOVER_REASONS,
} from '../reason-codes';
import type { CaseState } from './offer';

/**
 * The manual-action table (FIX-OPSW-011 D-2 to D-4) against the server's own sources: the declared
 * kinds and their record types (`invariants.ts`), and the execute route's owning keys
 * (`apps/api/src/routes/index.ts` with each domain's permission declarations).
 */
const ROOT = join(import.meta.dirname, '..', '..', '..', '..', '..');
const read = (...path: string[]): string => readFileSync(join(ROOT, ...path), 'utf8');

describe('the kinds equal the server’s declared kinds (OD-W8-17 A)', () => {
  const declared = read(
    'domains',
    'operations',
    'src',
    'domain',
    'state-machines',
    'invariants.ts',
  );
  const server = [...declared.matchAll(/kind: '([A-Z_]+)',[\s\S]*?targetType: '([A-Z_]+)'/g)].map(
    (m) => [m[1], m[2]],
  );

  it('same kinds, same record types, same order', () => {
    expect(server.length).toBeGreaterThan(0);
    expect(MANUAL_ACTION_KINDS.map((k) => [k.kind, k.targetType])).toEqual(server);
  });

  it('each kind’s input fields are the server’s declared ones (FIX-OPS-006 D-2)', () => {
    const blocks = declared
      .slice(declared.indexOf('export const MANUAL_ACTION_KINDS'))
      .split('Object.freeze({\n    kind:')
      .slice(1);
    const serverInput = blocks.map((block) => {
      const m = /input: Object\.freeze\(\{([^}]*)\}\)/.exec(block);
      return [...(m?.[1] ?? '').matchAll(/([a-z_]+): '([a-z]+)'/g)].map((f) => [f[1], f[2]]);
    });
    expect(serverInput.some((fields) => fields.length > 0)).toBe(true);
    expect(MANUAL_ACTION_KINDS.map((k) => k.input.map((f) => [f.name, f.type]))).toEqual(
      serverInput,
    );
  });

  it('a kind names its target only where the case is not about its record type', () => {
    for (const kind of MANUAL_ACTION_KINDS) {
      expect(kind.targetLabel === undefined, kind.kind).toBe(
        kind.subjectTypes.includes(kind.targetType),
      );
    }
  });

  it('a kind’s reasons are the list the server checks its proposal against, where it checks one', () => {
    const composition = read('apps', 'api', 'src', 'bootstrap.ts');
    const map = /export const MANUAL_ACTION_REASONS[^=]*= Object\.freeze\(\{([\s\S]*?)\}\);/.exec(
      composition,
    );
    const serverLists: [string, string][] = [
      ...(map?.[1] ?? '').matchAll(/^\s*([A-Z_]+): ([A-Z_]+),$/gm),
    ].map((m) => [m[1] ?? '', m[2] ?? '']);
    // `reason-codes.contract.test.ts` ties each of these lists to the server's constant
    const clientLists: Record<string, readonly ReasonOption[]> = {
      STAFF_TAKEOVER_REASONS: TAKEOVER_REASONS,
      STAFF_DISPATCH_ESCALATION_REASONS: DISPATCH_ESCALATION_REASONS,
      CREDENTIAL_REJECTION_REASONS,
    };
    expect(serverLists.map(([kind]) => kind)).toEqual([
      'DISPATCH_TAKEOVER',
      'DISPATCH_ASSIGN',
      'CREDENTIAL_REJECT',
    ]);
    for (const [kind, constant] of serverLists) {
      expect(kindEntry(kind)?.reasons, kind).toBe(clientLists[constant]);
    }
  });

  it('each owning key is the one the execute route checks', () => {
    const routes = read('apps', 'api', 'src', 'routes', 'index.ts');
    const keyOf = (constant: string): string => {
      for (const domain of ['marketplace-fulfillment', 'marketplace-supply', 'service-execution']) {
        const text = read(
          'domains',
          domain,
          'src',
          'application',
          'commands',
          domain === 'marketplace-supply' ? 'runtime.ts' : 'permissions.ts',
        );
        const m = new RegExp(
          `export const ${constant} = declare\\(\\{?\\s*(?:key: )?'([a-z.-]+)'`,
        ).exec(text);
        if (m !== null) return m[1] ?? '';
      }
      throw new Error(`${constant} not found`);
    };
    for (const kind of MANUAL_ACTION_KINDS) {
      const m = new RegExp(`${kind.kind}: ([A-Z_]+)\\.permission`).exec(routes);
      expect(m, kind.kind).not.toBeNull();
      expect(kind.owningPermission, kind.kind).toBe(keyOf(m?.[1] ?? ''));
    }
  });
});

const viewOf = (state: CaseState, subjectType: string): OpsCaseViewResponse => ({
  case: {
    id: '00000801-0000-4000-8000-000000000000',
    case_kind: 'SERVICE_RECOVERY',
    subject_type: subjectType,
    subject_id: '00000301-0000-4000-8000-000000000000',
    ops_queue_id: null,
    state,
    state_changed_at: '2026-12-01T09:00:00.000Z',
    opened_at: '2026-12-01T09:00:00.000Z',
    version: 1,
  },
  current_assignment: null,
  assignments: [],
  escalations: [],
  notes: [],
});

const actionIn = (state: OpsManualActionView['state'], kind = 'DISPATCH_TAKEOVER') =>
  ({
    id: '00000a01-0000-4000-8000-000000000000',
    action_kind: kind,
    target_type: 'SERVICE_REQUEST',
    target_id: '00000301-0000-4000-8000-000000000000',
    reason_code: 'CUSTOMER_REQUEST',
    recorded_input: {},
    state,
    proposed_by_user_id: '11111111-1111-4111-8111-111111111111',
    proposed_at: '2026-12-01T09:00:00.000Z',
    authorized_by_user_id: null,
    authorized_at: null,
    execution_started_at: null,
    outcome_code: null,
    finished_at: null,
    version: 1,
  }) satisfies OpsManualActionView;

describe('what is offered (D-2, D-3)', () => {
  const all = [
    OPS_ACTION_PROPOSE_PERMISSION,
    OPS_ACTION_AUTHORIZE_PERMISSION,
    OPS_ACTION_EXECUTE_PERMISSION,
    'dispatch.assign',
    'work-order.ended-assignment.close',
  ];

  it('proposes only kinds for the case’s subject type, with a closed reason list, on a working case', () => {
    const kinds = (state: CaseState, subject: string, permissions = all) =>
      proposableKinds(viewOf(state, subject), permissions).map((k) => k.kind);
    expect(kinds('OPEN', 'SERVICE_REQUEST')).toEqual(['DISPATCH_TAKEOVER', 'DISPATCH_ASSIGN']);
    // G-OPSW-011-1: the rejection-path confirm has no reason list and is not offered
    expect(kinds('IN_PROGRESS', 'WORK_ORDER')).toEqual(['WORK_ORDER_STAFF_CLOSE']);
    expect(kinds('OPEN', 'NOTIFICATION')).toEqual([]);
    expect(kinds('RESOLVED', 'WORK_ORDER')).toEqual([]);
    expect(kinds('OPEN', 'SERVICE_REQUEST', all.slice(1))).toEqual([]);
  });

  it('authorizes only a PROPOSED action, executes only an AUTHORIZED one with the owning key', () => {
    for (const state of Object.keys(ACTION_STATE_TEXT) as OpsManualActionView['state'][]) {
      const offer = actionOffer(actionIn(state), all, 'ASSIGNED');
      expect(offer.authorize, state).toBe(state === 'PROPOSED');
      expect(offer.execute, state).toBe(state === 'AUTHORIZED');
    }
    const authorized = actionIn('AUTHORIZED');
    expect(
      actionOffer(
        authorized,
        all.filter((k) => k !== 'dispatch.assign'),
        'ASSIGNED',
      ).execute,
    ).toBe(false);
    expect(
      actionOffer(
        authorized,
        all.filter((k) => k !== OPS_ACTION_EXECUTE_PERMISSION),
        'ASSIGNED',
      ).execute,
    ).toBe(false);
    expect(actionOffer(actionIn('PROPOSED'), all.slice(0, 1), 'ASSIGNED').authorize).toBe(false);
    expect(actionOffer(actionIn('AUTHORIZED', 'SOMETHING_NEW'), all, 'ASSIGNED').execute).toBe(
      false,
    );
  });

  it('offers no step once the case is not open (review M-1, requireCaseOpen)', () => {
    for (const caseState of ['RESOLVED', 'CLOSED'] as const) {
      expect(actionOffer(actionIn('PROPOSED'), all, caseState).authorize, caseState).toBe(false);
      expect(actionOffer(actionIn('AUTHORIZED'), all, caseState).execute, caseState).toBe(false);
    }
  });

  it('does not offer a kind again while an action of it is pending (review L-2)', () => {
    const view = viewOf('ASSIGNED', 'SERVICE_REQUEST');
    for (const state of ['PROPOSED', 'AUTHORIZED', 'EXECUTING'] as const) {
      // the pending kind only: the case's other kind stays offered
      expect(
        proposableKinds(view, all, [actionIn(state)]).map((k) => k.kind),
        state,
      ).toEqual(['DISPATCH_ASSIGN']);
    }
    for (const state of ['SUCCEEDED', 'FAILED', 'REJECTED'] as const) {
      expect(
        proposableKinds(view, all, [actionIn(state)]).map((k) => k.kind),
        state,
      ).toEqual(['DISPATCH_TAKEOVER', 'DISPATCH_ASSIGN']);
    }
  });

  it('an unknown answer is never a success; a failure offers no retry (D-4)', () => {
    expect(ACTION_STATE_TEXT.EXECUTING).not.toMatch(/succe/i);
    expect(ACTION_STATE_TEXT.EXECUTING).toMatch(/not known/);
    for (const state of ['EXECUTING', 'FAILED', 'REJECTED', 'SUCCEEDED'] as const) {
      const offer = actionOffer(actionIn(state), all, 'ASSIGNED');
      expect([offer.authorize, offer.execute], state).toEqual([false, false]);
    }
  });
});

describe('an action left unfinished on a case that ended', () => {
  it.each(['RESOLVED', 'CLOSED'] as const)('is not said to wait on a %s case', (state) => {
    for (const unfinished of ['PROPOSED', 'AUTHORIZED'] as const) {
      const text = actionStateText(unfinished, state);
      expect(text).not.toContain('waiting');
      expect(text).toContain(`the case is ${state.toLowerCase()}, so it can no longer go on`);
    }
    for (const other of ['EXECUTING', 'SUCCEEDED', 'REJECTED', 'FAILED'] as const) {
      expect(actionStateText(other, state)).toBe(ACTION_STATE_TEXT[other]);
    }
  });

  it('waits while the case works', () => {
    expect(actionStateText('PROPOSED', 'ESCALATED')).toBe(ACTION_STATE_TEXT.PROPOSED);
    expect(actionStateText('AUTHORIZED', 'ASSIGNED')).toBe(ACTION_STATE_TEXT.AUTHORIZED);
  });
});

describe('the recorded input (FIX-OPS-006 D-2, D-8)', () => {
  const reject = kindEntry('CREDENTIAL_REJECT');
  const assign = kindEntry('DISPATCH_ASSIGN');
  const takeover = kindEntry('DISPATCH_TAKEOVER');
  if (reject === undefined || assign === undefined || takeover === undefined) {
    throw new Error('kinds missing');
  }
  const ID = '00000c01-0000-4000-8000-000000000000';

  it('is exactly the kind’s fields, each of its type, or nothing', () => {
    expect(recordedInputOf(takeover, { anything: 'x' })).toEqual({});
    expect(recordedInputOf(reject, { credential_version: '3', target: ID })).toEqual({
      credential_version: 3,
    });
    expect(recordedInputOf(assign, { assignee_technician_id: ID })).toEqual({
      assignee_technician_id: ID,
    });
    for (const bad of ['', '0', '-1', '1.5', '03', ' 3', '3 ', '1e3', 'three', '9'.repeat(16)]) {
      expect(recordedInputOf(reject, { credential_version: bad }), bad).toBeUndefined();
    }
    for (const bad of ['', 'not-an-id', ID.toUpperCase(), ` ${ID}`, `${ID}0`]) {
      expect(recordedInputOf(assign, { assignee_technician_id: bad }), bad).toBeUndefined();
      expect(isRecordId(bad), bad).toBe(false);
      // said beside the field, but not before anything is typed
      for (const f of assign.input) expect(typedFieldOk(f, bad), bad).toBe(bad === '');
    }
    expect(isRecordId(ID)).toBe(true);
  });

  it('a credential kind is offered on a technician’s or contractor’s case, with its reason list', () => {
    const permissions = [OPS_ACTION_PROPOSE_PERMISSION];
    const kinds = (subject: string) =>
      proposableKinds(viewOf('OPEN', subject), permissions).map((k) => k.kind);
    // G-OPS-006-3: the verify has no closed reason list and is not offered
    expect(kinds('TECHNICIAN')).toEqual(['CREDENTIAL_REJECT']);
    expect(kinds('CONTRACTOR')).toEqual(['CREDENTIAL_REJECT']);
    expect(kinds('SERVICE_REQUEST')).toEqual(['DISPATCH_TAKEOVER', 'DISPATCH_ASSIGN']);
    expect(kinds('NOTIFICATION')).toEqual([]);
  });

  it('is shown with the kind’s labels, and any other recorded field by its name', () => {
    const base = actionIn('PROPOSED', 'CREDENTIAL_REJECT');
    expect(recordedInputText(base)).toEqual([]);
    expect(recordedInputText({ ...base, recorded_input: { credential_version: 3 } })).toEqual([
      'Credential version: 3',
    ]);
    expect(
      recordedInputText({
        ...base,
        recorded_input: { zeta: 'x', credential_version: 3, alpha: 1 },
      }),
    ).toEqual(['Credential version: 3', 'alpha: 1', 'zeta: x']);
    expect(
      recordedInputText({ ...actionIn('PROPOSED', 'NOT_A_KIND'), recorded_input: { a: 'b' } }),
    ).toEqual(['a: b']);
  });
});

describe('the next step after a refused action (G-OPS-006-4)', () => {
  it('somebody behind it has a tie to the record: ask another staff member', () => {
    for (const [kind, code] of [
      ['DISPATCH_ASSIGN', 'FULFILLMENT_ACTOR_NOT_PERMITTED'],
      ['WORK_ORDER_STAFF_CLOSE', 'SERVICE_ACTOR_NOT_PERMITTED'],
      ['CREDENTIAL_VERIFY', 'SUPPLY_SELF_APPROVAL_REFUSED'],
    ] as const) {
      expect(outcomeNextStep(kind, code), code).toBe(
        'Ask another staff member to propose it again, and others to authorize and execute it. None of them may have a connection to the job or to the company.',
      );
    }
  });

  it('a path to go on with the work after the assignment ended: the staff close is the way out', () => {
    expect(outcomeNextStep('REJECTION_PATH_CONFIRM', 'SERVICE_ACTOR_NOT_PERMITTED')).toBe(
      'If the technician chose to go on with the work and their assignment has ended, nobody can confirm that: propose “Close the work order (assignment ended)” instead. In every other case, ask another staff member to propose it again, and others to authorize and execute it. None of them may have a connection to the job or to the company.',
    );
  });

  it('a company that could not be read: propose it again later, not another person', () => {
    const text = outcomeNextStep('CREDENTIAL_REJECT', 'SUPPLY_DECIDER_SCOPE_UNKNOWN');
    expect(text).toContain('Propose it again later');
    expect(text).not.toContain('another staff member');
  });

  it('every other outcome is said by its code alone', () => {
    for (const code of [null, 'APPLIED', 'VERSION_CONFLICT']) {
      expect(outcomeNextStep('REJECTION_PATH_CONFIRM', code), String(code)).toBeUndefined();
    }
  });
});
