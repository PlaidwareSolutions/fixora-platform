import { describe, expect, it } from 'vitest';

import {
  accountStepsFor,
  changePermission,
  decisionsFor,
  offerableRoles,
  pathOf,
  reasonProblem,
} from './rules';

const CATALOG = [
  { role_key: 'contractor_admin', role_kind: 'partner', scope_type: 'organization' },
  { role_key: 'homeowner', role_kind: 'customer', scope_type: 'platform' },
  { role_key: 'market_lead', role_kind: 'customer', scope_type: 'market' },
  { role_key: 'ops_agent', role_kind: 'staff', scope_type: 'platform' },
  { role_key: 'platform_admin', role_kind: 'staff', scope_type: 'platform' },
] as const;

const holding = (...keys: string[]) => ({
  role_assignments: keys.map((key, index) => ({
    role_assignment_id: `a-${String(index)}`,
    role_key: key,
    role_kind: 'staff',
    scope: { type: 'platform' },
    assigned_at: '2026-11-01T00:00:00.000Z',
  })),
});

const ALL = ['role.assign', 'role.revoke', 'role-change.propose'];

describe('the account steps (FIX-MGMT-012 D-4; the account state machine)', () => {
  it('follows the transitions: suspend from active, reinstate from suspended, close from any open state', () => {
    expect(accountStepsFor('ACTIVE', false)).toEqual(['suspend', 'close']);
    expect(accountStepsFor('SUSPENDED', false)).toEqual(['reinstate', 'close']);
    expect(accountStepsFor('PENDING_VERIFICATION', false)).toEqual(['close']);
    expect(accountStepsFor('CLOSED', false)).toEqual([]);
    expect(accountStepsFor('SOMETHING_NEW', false)).toEqual([]);
    expect(accountStepsFor('ACTIVE', true)).toEqual([]);
  });
});

describe('the reason (the server rule: not blank, at most 500, one line)', () => {
  it('names the first problem, or none', () => {
    expect(reasonProblem('')).toBe('Give a reason.');
    expect(reasonProblem('   ')).toBe('Give a reason.');
    expect(reasonProblem('x'.repeat(501))).toBe('At most 500 characters.');
    expect(reasonProblem('x'.repeat(500))).toBeUndefined();
    expect(reasonProblem('two\nlines')).toBe('One line, with no control characters.');
    // C1 controls too, as the server's \p{Cc}
    expect(reasonProblem('next\u0085line')).toBe('One line, with no control characters.');
    expect(reasonProblem('Asked by the person')).toBeUndefined();
  });
});

describe('the roles offered (AC-3; OD-W8-04 B)', () => {
  it('a staff role takes the two-person path and its key; other kinds the direct keys', () => {
    expect(pathOf('staff')).toBe('two_person');
    expect(pathOf('customer')).toBe('direct');
    expect(changePermission('staff', 'assign')).toBe('role-change.propose');
    expect(changePermission('staff', 'revoke')).toBe('role-change.propose');
    expect(changePermission('customer', 'assign')).toBe('role.assign');
    expect(changePermission('partner', 'revoke')).toBe('role.revoke');
  });

  it('offers only catalog roles at a scope the command takes, never one already held at platform scope', () => {
    const offered = offerableRoles(CATALOG, holding('ops_agent'), ALL, true);
    expect(offered.map((role) => role.role_key)).toEqual([
      'homeowner',
      'market_lead',
      'platform_admin',
    ]);
  });

  it('offers a market role only when markets can be named', () => {
    const offered = offerableRoles(CATALOG, holding(), ALL, false);
    expect(offered.map((role) => role.role_key)).toEqual([
      'homeowner',
      'ops_agent',
      'platform_admin',
    ]);
  });

  it('offers a role only on a path the person holds the key of', () => {
    expect(
      offerableRoles(CATALOG, holding(), ['role.assign'], true).map((r) => r.role_key),
    ).toEqual(['homeowner', 'market_lead']);
    expect(
      offerableRoles(CATALOG, holding(), ['role-change.propose'], true).map((r) => r.role_key),
    ).toEqual(['ops_agent', 'platform_admin']);
    expect(offerableRoles(CATALOG, holding(), [], true)).toEqual([]);
  });

  it('offers nothing the catalog does not list: an empty catalog offers nothing', () => {
    expect(offerableRoles([], holding(), ALL, true)).toEqual([]);
  });
});

describe('the decisions offered on a proposed change (FIX-ID-009 D-12, D-13)', () => {
  const ME = 'me';
  it('the proposer may withdraw but not approve', () => {
    expect(decisionsFor({ kind: 'assign', user_id: 'x', proposed_by: ME }, ME)).toEqual({
      approve: false,
      decline: true,
    });
  });
  it('the subject of an assignment may not approve it, nor decline what they did not propose', () => {
    expect(decisionsFor({ kind: 'assign', user_id: ME, proposed_by: 'y' }, ME)).toEqual({
      approve: false,
      decline: false,
    });
  });
  it('the subject of a revocation may approve it', () => {
    expect(decisionsFor({ kind: 'revoke', user_id: ME, proposed_by: 'y' }, ME)).toEqual({
      approve: true,
      decline: false,
    });
  });
  it('a third person may do both; an unknown person neither', () => {
    expect(decisionsFor({ kind: 'assign', user_id: 'x', proposed_by: 'y' }, ME)).toEqual({
      approve: true,
      decline: true,
    });
    expect(decisionsFor({ kind: 'assign', user_id: 'x', proposed_by: 'y' }, undefined)).toEqual({
      approve: false,
      decline: false,
    });
  });
});
