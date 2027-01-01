import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  ROLE_CHOICES,
  canReview,
  changeRefusal,
  consequences,
  heldRoles,
  identityOf,
  isEditable,
  memberRef,
  reloadsAfter,
  roleName,
  sameRoles,
  toggleRole,
} from './team';

const api = (code: string) => ({
  kind: 'api' as const,
  status: 409,
  code,
  message: 'x',
  retryable: false,
  details: {},
  correlationId: 'c',
});

describe('the roles on offer (OD-W3-07)', () => {
  it('are exactly the two partner roles of the shared label table, administrator first', () => {
    expect(ROLE_CHOICES).toEqual(['contractor_admin', 'technician']);
  });

  it('shows an unknown key as "Other role", never raw, and never a prototype name', () => {
    expect(roleName('contractor_admin')).toBe('Administrator');
    expect(roleName('technician')).toBe('Technician');
    expect(roleName('future_role')).toBe('Other role');
    expect(roleName('toString')).toBe('Other role');
    expect(roleName('__proto__')).toBe('Other role');
  });

  it('splits what a member holds into settable roles and the rest', () => {
    expect(heldRoles(['technician', 'contractor_admin'])).toEqual({
      known: ['contractor_admin', 'technician'],
      unknown: 0,
    });
    expect(heldRoles(['technician', 'future_role'])).toEqual({ known: ['technician'], unknown: 1 });
    expect(heldRoles([])).toEqual({ known: [], unknown: 0 });
  });

  it('offers a change only for a member who holds known roles and nothing else (fail closed)', () => {
    expect(isEditable(['technician'])).toBe(true);
    expect(isEditable(['contractor_admin', 'technician'])).toBe(true);
    expect(isEditable(['technician', 'future_role'])).toBe(false);
    expect(isEditable(['future_role'])).toBe(false);
    expect(isEditable([])).toBe(false);
  });
});

describe('choosing roles', () => {
  it('toggles one role and keeps the display order and no duplicate', () => {
    expect(toggleRole(['technician'], 'contractor_admin', true)).toEqual([
      'contractor_admin',
      'technician',
    ]);
    expect(toggleRole(['contractor_admin', 'technician'], 'contractor_admin', false)).toEqual([
      'technician',
    ]);
    expect(toggleRole(['technician'], 'technician', true)).toEqual(['technician']);
    expect(toggleRole(['technician'], 'technician', false)).toEqual([]);
  });

  it('compares sets, not orders', () => {
    expect(sameRoles(['technician', 'contractor_admin'], ['contractor_admin', 'technician'])).toBe(
      true,
    );
    expect(sameRoles(['technician'], ['contractor_admin'])).toBe(false);
  });

  it('allows a review only for a non-empty selection that differs from what is held', () => {
    expect(canReview(['technician'], ['contractor_admin'])).toBe(true);
    expect(canReview(['technician'], ['technician'])).toBe(false);
    expect(canReview(['technician'], [])).toBe(false);
  });
});

describe('the consequence sentences', () => {
  it('name what is gained and what is lost, looking each role up', () => {
    const lines = consequences(['technician'], ['contractor_admin'], 'other');
    expect(lines[0]).toContain('This member will be able to manage the company profile');
    expect(lines[1]).toContain('This member will no longer be able to work as a technician');
    expect(lines.at(-1)).toContain('takes effect the next time the app is used');
    expect(lines.at(-1)).toContain('at least one administrator');
  });

  it('speaks to the person for their own row and does not guess when it cannot tell', () => {
    expect(consequences(['contractor_admin'], ['technician'], 'self')[1]).toContain(
      'You will no longer be able to manage',
    );
    expect(consequences(['contractor_admin'], ['technician'], 'unknown')[1]).toContain(
      'we could not confirm',
    );
  });

  it('names only the change when a role is added to a sole proprietor', () => {
    const lines = consequences(['contractor_admin'], ['contractor_admin', 'technician'], 'other');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('work as a technician');
  });
});

describe('the refusals', () => {
  it('names the stable codes the role route gives', () => {
    expect(changeRefusal(api('IDENTITY_ORGANIZATION_ADMIN_REQUIRED'))).toBe('last_administrator');
    expect(changeRefusal(api('IDENTITY_ORGANIZATION_MEMBER_NOT_FOUND'))).toBe('already_gone');
    expect(changeRefusal(api('IDENTITY_ROLE_NOT_FOUND'))).toBe('role_unavailable');
    expect(changeRefusal(api('IDENTITY_ROLE_SCOPE_NOT_ALLOWED'))).toBe('role_unavailable');
    expect(changeRefusal(api('AUTH_RECENT_SIGN_IN_REQUIRED'))).toBe('sign_in_again');
    expect(changeRefusal(api('AUTH_REQUIRED'))).toBeUndefined();
    expect(changeRefusal(api('OTHER'))).toBeUndefined();
    expect(changeRefusal({ kind: 'network', correlationId: 'c' })).toBeUndefined();
  });

  it('reloads after a change and when the member is already gone, and for no other refusal', () => {
    expect(reloadsAfter({ ok: true })).toBe(true);
    expect(
      reloadsAfter({ ok: false, failure: api('IDENTITY_ORGANIZATION_MEMBER_NOT_FOUND') }),
    ).toBe(true);
    expect(reloadsAfter({ ok: false, failure: api('IDENTITY_ORGANIZATION_ADMIN_REQUIRED') })).toBe(
      false,
    );
    // the review stays open, so the change is confirmed again after the sign-in
    expect(reloadsAfter({ ok: false, failure: api('AUTH_RECENT_SIGN_IN_REQUIRED') })).toBe(false);
    expect(reloadsAfter({ ok: false, failure: { kind: 'network', correlationId: 'c' } })).toBe(
      false,
    );
  });
});

describe('who a row is', () => {
  it('is unknown while the person own memberships have not loaded', () => {
    expect(identityOf('u1', undefined)).toBe('unknown');
    expect(identityOf('u1', 'u1')).toBe('self');
    expect(identityOf('u1', 'u2')).toBe('other');
    expect(memberRef('abcdef0123456789')).toBe('abcdef01');
  });
});

describe('ADR-0012 R10 in this screen', () => {
  it('never compares a role key against a literal', () => {
    for (const file of ['team.ts', 'team.tsx']) {
      const path = file.endsWith('x') ? join('..', 'components', file) : file;
      const text = readFileSync(join(import.meta.dirname, path), 'utf8');
      // a role key may be a table key or an argument; it is never the operand of a comparison
      expect(text, file).not.toMatch(/[!=]==?\s*['"](contractor_admin|technician)['"]/);
      expect(text, file).not.toMatch(/['"](contractor_admin|technician)['"]\s*[!=]==?/);
      expect(text, file).not.toMatch(
        /\.(includes|startsWith)\(\s*['"](contractor_admin|technician)['"]/,
      );
      expect(text, file).not.toMatch(/case\s+['"](contractor_admin|technician)['"]/);
    }
  });
});
