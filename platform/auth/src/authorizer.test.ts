import { describe, expect, expectTypeOf, test } from 'vitest';

import {
  type AuthorizationDecision,
  type Authorizer,
  DENY_ALL_AUTHORIZER,
  MAX_RESOURCE_ID_LENGTH,
  MAX_RESOURCE_TYPE_LENGTH,
  isAuthorizationDecision,
  isStaffGrant,
  readAllowingGrant,
  readDecision,
  readResource,
} from './authorizer.js';
import { definePermission } from './permission.js';
import { authenticatedPrincipal } from './principal.js';

const permission = definePermission({
  key: 'fixture.widget.update',
  owner: 'FIX-PLAT-005',
  description: 'Update a fixture widget.',
});
const principal = authenticatedPrincipal({ provider: 'fake', subject: 'alice' });

describe('the decision', () => {
  test('is a closed union of allow and deny', () => {
    expectTypeOf<AuthorizationDecision['kind']>().toEqualTypeOf<'allow' | 'deny'>();
    expectTypeOf<Authorizer['decide']>().returns.toEqualTypeOf<Promise<AuthorizationDecision>>();
  });

  test('exact decisions are read as fresh frozen copies', () => {
    for (const kind of ['allow', 'deny'] as const) {
      const input = { kind };
      const decision = readDecision(input);
      expect(decision).toEqual({ kind });
      expect(decision).not.toBe(input);
      expect(Object.isFrozen(decision)).toBe(true);
      expect(isAuthorizationDecision(input)).toBe(true);
    }
  });

  test('everything else is not a decision, so it can never become an allow', () => {
    const inherited = Object.create({ kind: 'allow' }) as unknown;
    const cases: unknown[] = [
      undefined,
      null,
      true,
      'allow',
      1,
      [],
      {},
      { kind: 'ALLOW' },
      { kind: 'permit' },
      { kind: 'allow', reason: 'extra' },
      { kind: 'deny', subject: 'alice' },
      { allowed: true },
      inherited,
      Promise.resolve({ kind: 'allow' }),
    ];
    for (const value of cases) {
      expect(readDecision(value)).toBeUndefined();
      expect(isAuthorizationDecision(value)).toBe(false);
    }
  });

  test('a hostile value never throws and is read once', () => {
    const hostile = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error('fixture trap');
        },
      },
    );
    expect(readDecision(hostile)).toBeUndefined();
    let reads = 0;
    const changing = {
      get kind() {
        reads += 1;
        return reads === 1 ? 'deny' : 'allow';
      },
    };
    expect(readDecision(changing)).toEqual({ kind: 'deny' });
    expect(reads).toBe(1);
  });
});

describe('the allowing grant (FIX-SEC-004 H-S1)', () => {
  const staff = { role: 'platform_admin', roleKind: 'staff', scopeType: 'platform' } as const;

  test('an allow may name the grant that allowed it, read as a fresh frozen copy', () => {
    const input = { kind: 'allow', allowedBy: { ...staff } };
    const decision = readDecision(input);
    expect(decision).toEqual({ kind: 'allow', allowedBy: staff });
    expect(decision).not.toBe(input);
    expect(Object.isFrozen(decision)).toBe(true);
    expect(Object.isFrozen((decision as { allowedBy: object }).allowedBy)).toBe(true);
    expect(isAuthorizationDecision(input)).toBe(true);
  });

  test('a malformed grant makes the value no decision, never a plain allow', () => {
    const cases: unknown[] = [
      { kind: 'allow', allowedBy: undefined },
      { kind: 'allow', allowedBy: null },
      { kind: 'allow', allowedBy: 'staff' },
      { kind: 'allow', allowedBy: { role: 'platform_admin', scopeType: 'platform' } },
      { kind: 'allow', allowedBy: { ...staff, roleKind: 'admin' } },
      { kind: 'allow', allowedBy: { ...staff, role: 'Platform Admin' } },
      { kind: 'allow', allowedBy: { ...staff, scopeType: '' } },
      { kind: 'allow', allowedBy: { ...staff, extra: 1 } },
      { kind: 'deny', allowedBy: staff },
      { kind: 'allow', allowedBy: staff, reason: 'extra' },
    ];
    for (const value of cases) expect(readDecision(value)).toBeUndefined();
  });

  test('only a staff role kind is a staff grant', () => {
    expect(isStaffGrant(readAllowingGrant(staff))).toBe(true);
    expect(isStaffGrant({ role: 'homeowner', roleKind: 'customer', scopeType: 'platform' })).toBe(
      false,
    );
    expect(
      isStaffGrant({ role: 'contractor_admin', roleKind: 'partner', scopeType: 'organization' }),
    ).toBe(false);
    expect(isStaffGrant(undefined)).toBe(false);
  });
});

describe('the resource reference', () => {
  test('a valid reference is read as a frozen copy with the two fields only', () => {
    const input = { type: 'fixture_widget', id: 'widget-1', owner: 'ignored' };
    const resource = readResource(input);
    expect(resource).toEqual({ type: 'fixture_widget', id: 'widget-1' });
    expect(Object.isFrozen(resource)).toBe(true);
    expect(readResource({ type: 'a'.repeat(MAX_RESOURCE_TYPE_LENGTH), id: 'x' })).toBeDefined();
    expect(readResource({ type: 'w', id: 'i'.repeat(MAX_RESOURCE_ID_LENGTH) })).toBeDefined();
  });

  test('anything outside the bounds is refused', () => {
    for (const value of [
      undefined,
      null,
      'widget-1',
      { type: 'widget' },
      { id: 'widget-1' },
      { type: 'Widget', id: 'w' },
      { type: '1widget', id: 'w' },
      { type: 'wid get', id: 'w' },
      { type: 'a'.repeat(MAX_RESOURCE_TYPE_LENGTH + 1), id: 'w' },
      { type: 'widget', id: '' },
      { type: 'widget', id: '   ' },
      { type: 'widget', id: 'w\u0000' },
      { type: 'widget', id: 'i'.repeat(MAX_RESOURCE_ID_LENGTH + 1) },
      { type: 'widget', id: 1 },
    ]) {
      expect(readResource(value)).toBeUndefined();
    }
  });
});

describe('DENY_ALL_AUTHORIZER', () => {
  test('denies every request and is frozen', async () => {
    expect(DENY_ALL_AUTHORIZER.name).toBe('deny-all');
    expect(Object.isFrozen(DENY_ALL_AUTHORIZER)).toBe(true);
    expect(await DENY_ALL_AUTHORIZER.decide({ principal, permission })).toEqual({ kind: 'deny' });
    expect(
      await DENY_ALL_AUTHORIZER.decide({
        principal,
        permission,
        resource: { type: 'widget', id: 'w' },
      }),
    ).toEqual({ kind: 'deny' });
  });
});
