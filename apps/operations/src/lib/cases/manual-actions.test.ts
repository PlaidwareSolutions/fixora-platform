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
  MANUAL_ACTION_KINDS,
  actionOffer,
  proposableKinds,
} from './manual-actions';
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

  it('each owning key is the one the execute route checks', () => {
    const routes = read('apps', 'api', 'src', 'routes', 'index.ts');
    const keyOf = (constant: string): string => {
      for (const domain of ['marketplace-fulfillment', 'service-execution']) {
        const text = read('domains', domain, 'src', 'application', 'commands', 'permissions.ts');
        const m = new RegExp(`export const ${constant} = declare\\(\\{\\s*key: '([a-z.-]+)'`).exec(
          text,
        );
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
    expect(kinds('OPEN', 'SERVICE_REQUEST')).toEqual(['DISPATCH_TAKEOVER']);
    // G-OPSW-011-1: the rejection-path confirm has no reason list and is not offered
    expect(kinds('IN_PROGRESS', 'WORK_ORDER')).toEqual(['WORK_ORDER_STAFF_CLOSE']);
    expect(kinds('OPEN', 'TECHNICIAN')).toEqual([]);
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
      expect(proposableKinds(view, all, [actionIn(state)]), state).toEqual([]);
    }
    for (const state of ['SUCCEEDED', 'FAILED', 'REJECTED'] as const) {
      expect(proposableKinds(view, all, [actionIn(state)]).length, state).toBe(1);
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
