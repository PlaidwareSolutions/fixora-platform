import type { ApiResult } from '@fixora/api-client';
import { type SignInProvider, createSessionController } from '@fixora/auth-client';
import { describe, expect, it } from 'vitest';

import { clearFindingIntentsOnSignOut, createFindingIntentStore } from './finding-intents';
import { findWorkOrder, loadFindings } from './findings';
import type { StorageLike } from './job-intents';
import { clearPartIntentsOnSignOut, createPartIntentStore } from './part-intents';
import { loadEquipment, loadParts } from './parts';
import { loadScope } from './scope';
import { loadScopeChange } from './scope-change';
import {
  clearScopeChangeIntentsOnSignOut,
  createScopeChangeIntentStore,
} from './scope-change-intents';
import { clearScopeIntentsOnSignOut, createScopeIntentStore } from './scope-intents';
import { isExpiredAnswer } from './use-load';

/**
 * FIX-TECH-OWNER-BIND-3: each job-intent screen's OWN load (open, "Read ... again") reads
 * `findWorkOrder` and then its screen read, each through `session.withRenewal`. Before
 * FIX-AUTH-CLIENT-RENEWAL-SUBJECT a renewal there resent the read under whoever the provider then
 * held, and a failed resend showed the first person's draft in the error state (FIX-TECH-OWNER-BIND-2
 * plan section 10). Driven here with each REAL load helper on the REAL session controller, the app's
 * REAL store cleanups registered on it, and a provider that names another person at the renewal:
 * the read is not resent, the session stays signed in with the epoch moved (the `Protected` key, so
 * the screen remounts and its draft is gone), and every stored entry of the first person is gone.
 */
const A = 'provider-person-a';
const B = 'provider-person-b';
const OWNER_A = '44444444-4444-4444-8444-444444444444';
const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';

const expired: ApiResult<never> = {
  ok: false,
  failure: {
    kind: 'api',
    status: 401,
    code: 'AUTH_SESSION_EXPIRED',
    message: 'x',
    retryable: false,
    details: {},
    correlationId: 'exp',
  },
};
const outage: ApiResult<never> = {
  ok: false,
  failure: {
    kind: 'api',
    status: 500,
    code: 'INTERNAL_UNEXPECTED',
    message: 'x',
    retryable: true,
    details: {},
    correlationId: 'ref-500',
  },
};

function memoryStorage(): StorageLike & { readonly keys: () => string[] } {
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      items.set(key, value);
    },
    removeItem: (key) => {
      items.delete(key);
    },
    keys: () => [...items.keys()],
  };
}

/**
 * A device signed in as A, with one stored send of A in each of the four job-intent stores. `after`
 * is the provider's subject once the session is renewed (`undefined`: the provider cannot tell).
 * The first call of `operation` answers "session expired"; every later call of it answers an
 * outage (the next person's read fails); other operations answer an outage too.
 */
async function world(after: string | undefined, operation: string) {
  let subject: string | undefined = A;
  let restores = 0;
  const provider = {
    name: 'test',
    methods: ['email_code'],
    oauthProviders: [],
    contentSecurityOrigins: { connect: [], script: [], frame: [] },
    restore: () => {
      // the first restore is the page load (A); the next is the renewal inside withRenewal
      restores += 1;
      if (restores > 1) subject = after;
      return Promise.resolve('signed_in');
    },
    signIn: () => Promise.resolve({ kind: 'signed_in' }),
    signOut: () => Promise.resolve(),
    credential: () => Promise.resolve('token'),
    subject: () => subject,
  } as unknown as SignInProvider;
  const session = createSessionController({ provider });
  const storage = memoryStorage();
  // the app's own registrations (lib/app-context.tsx), over this device's storage
  clearFindingIntentsOnSignOut(session, storage);
  clearScopeIntentsOnSignOut(session, storage);
  clearScopeChangeIntentsOnSignOut(session, storage);
  clearPartIntentsOnSignOut(session, storage);
  await session.restore();
  const stores = {
    findings: createFindingIntentStore(storage),
    scope: createScopeIntentStore(storage),
    scopeChange: createScopeChangeIntentStore(storage),
    parts: createPartIntentStore(storage),
  };
  stores.findings.begin(REQUEST, OWNER_A, WORK_ORDER, 'accept', { expected_version: 3 });
  stores.scope.begin(REQUEST, OWNER_A, WORK_ORDER, 'start', { expected_version: 4 });
  stores.scopeChange.begin(REQUEST, OWNER_A, WORK_ORDER, 'path', {
    expected_version: 4,
    choice: 'RESUME',
  });
  stores.parts.begin(REQUEST, OWNER_A, WORK_ORDER, 'record', {
    expected_version: 5,
    description: 'Inducer motor',
    quantity: 1,
    installed_at: '2030-01-05T15:00:00.000Z',
    manufacturer: null,
    model_number: null,
    serial_number: null,
    supersedes_installed_part_id: null,
    equipment_id: null,
  });
  const calls: string[] = [];
  const api = {
    call: (name: string) => {
      calls.push(name);
      const first = name === operation && calls.filter((c) => c === name).length === 1;
      return Promise.resolve(first ? expired : outage);
    },
  } as never;
  const held = () => ({
    findings: stores.findings.hasAny(),
    scope: stores.scope.hasAny(),
    scopeChange: stores.scopeChange.hasAny(),
    parts: stores.parts.hasAny(),
  });
  return { session, api, calls, held, restores: () => restores };
}

const NONE = { findings: false, scope: false, scopeChange: false, parts: false };
const ALL = { findings: true, scope: true, scopeChange: true, parts: true };

type Load = (api: never) => Promise<ApiResult<unknown>>;
/** Each read of the four screens' loads, by the operation that answers "expired" first. */
const LOADS: readonly (readonly [string, string, Load])[] = [
  [
    'every screen: findWorkOrder (the self read)',
    'getOrganizationMemberships',
    (api) => findWorkOrder(api, REQUEST, 'c'),
  ],
  ['findings: loadFindings', 'getTechnicianFindings', (api) => loadFindings(api, WORK_ORDER, 'c')],
  ['scope: loadScope', 'getCurrentScopeAsTechnician', (api) => loadScope(api, WORK_ORDER, 'c')],
  [
    'scope change: loadScopeChange',
    'getCurrentScopeAsTechnician',
    (api) => loadScopeChange(api, WORK_ORDER, 'c'),
  ],
  ['parts: loadParts', 'getInstalledPartsAsTechnician', (api) => loadParts(api, WORK_ORDER, 'c')],
  [
    'parts: loadEquipment',
    'listTechnicianPropertyEquipment',
    (api) => loadEquipment(api, REQUEST, 'c'),
  ],
];

describe('FIX-TECH-OWNER-BIND-3: a load renewed to another person', () => {
  for (const [name, operation, load] of LOADS) {
    it(`${name}: the read is not resent, the expired answer comes back, the epoch moves (the screen remounts), no sign-in prompt, every stored send of the first person is gone`, async () => {
      const w = await world(B, operation);
      expect(w.held()).toEqual(ALL);
      const answer = await w.session.withRenewal(() => load(w.api), isExpiredAnswer);
      expect(w.calls.filter((c) => c === operation)).toHaveLength(1);
      expect(w.restores()).toBe(2);
      expect(answer).toEqual(expired);
      expect(w.session.getState()).toEqual({ status: 'signed_in', epoch: 1 });
      expect(w.held()).toEqual(NONE);
    });
  }

  it('a provider that cannot name the person after the renewal fails closed the same way', async () => {
    const w = await world(undefined, 'getOrganizationMemberships');
    const answer = await w.session.withRenewal(
      () => findWorkOrder(w.api, REQUEST, 'c'),
      isExpiredAnswer,
    );
    expect(w.calls).toEqual(['getOrganizationMemberships']);
    expect(answer).toEqual(expired);
    expect(w.session.getState()).toEqual({ status: 'signed_in', epoch: 1 });
    expect(w.held()).toEqual(NONE);
  });
});

describe('FIX-TECH-OWNER-BIND-3: a load renewed to the SAME person', () => {
  for (const [name, operation, load] of LOADS) {
    it(`${name}: one resend, its answer comes back, no epoch (the screen stays mounted), every stored send kept`, async () => {
      const w = await world(A, operation);
      const answer = await w.session.withRenewal(() => load(w.api), isExpiredAnswer);
      expect(w.calls.filter((c) => c === operation)).toHaveLength(2);
      expect(answer.ok).toBe(false);
      expect(answer).not.toEqual(expired);
      expect(w.session.getState()).toEqual({ status: 'signed_in' });
      expect(w.held()).toEqual(ALL);
    });
  }
});
