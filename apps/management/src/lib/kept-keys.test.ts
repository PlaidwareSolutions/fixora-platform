import { createApiClient } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { proposeAiRollout } from './ai/ai-api';
import type { CommandDeps } from './commands/command-api';
import { grantEntitlement } from './ecosystem/ecosystem-api';
import { draftChange } from './config/config-api';
import { ecosystemCopy, ecosystemRefusalCopy } from './ecosystem/refusals';
import { proposeRollout } from './flags/flags-api';
import { json, ok, problem, setup } from './test-api';
import { assignRole, proposeChange } from './users/users-api';

/**
 * A command whose answer was lost and whose effect was undone before the person pressed again, against
 * a server that keeps answers as Fixora's does: a key it has answered with a success is answered with
 * that success again (`idempotency-replayed`), and nothing runs. The server refuses each of these
 * commands while what it made is in force, so a second run never makes a second record.
 */
const ID = '55555555-5555-4555-8555-555555555555';
const OTHER = '66666666-6666-4666-8666-666666666666';

async function server(code: string, details: Record<string, unknown> = {}) {
  const { deps } = await setup([]);
  const state = { active: false, made: 0 };
  const kept = new Map<string, unknown>();
  const keys: string[] = [];
  let lose: 'no' | 'all' | 'once' = 'no';
  let down = false;
  let signedIn = true;
  const api = createApiClient({
    baseUrl: 'https://api.example.test',
    client: { app: 'management-web', version: 't', buildId: 't' },
    credential: () => 'credential.for.test',
    fetch: (_url, init) => {
      if (down) return Promise.reject(new TypeError('network'));
      const key = (init?.headers as Record<string, string>)['idempotency-key'] ?? '';
      keys.push(key);
      if (!signedIn) return Promise.resolve(problem(401, 'AUTH_RECENT_SIGN_IN_REQUIRED'));
      if (kept.has(key)) {
        const again = json(201, kept.get(key));
        again.headers.set('idempotency-replayed', 'true');
        return Promise.resolve(again);
      }
      if (state.active) return Promise.resolve(problem(409, code, details));
      state.active = true;
      state.made += 1;
      const data = { made: state.made };
      kept.set(key, { data, meta: { request_id: ID, correlation_id: ID } });
      if (lose === 'no') return Promise.resolve(ok(data, 201));
      down = lose === 'all';
      if (lose === 'once') state.active = false;
      lose = 'no';
      return Promise.reject(new TypeError('network'));
    },
  });
  return {
    deps: { ...deps, api } satisfies CommandDeps,
    state,
    keys,
    lose: (how: 'all' | 'once') => {
      lose = how;
    },
    up: () => {
      down = false;
    },
    sign: (recent: boolean) => {
      signedIn = recent;
    },
  };
}

const ROLE_HELD = {
  machine: 'role_assignment',
  operation: 'AssignRole',
  current_state: 'active',
  target_state: 'active',
};

describe.each([
  {
    name: 'a role',
    code: 'IDENTITY_TRANSITION_NOT_ALLOWED',
    details: ROLE_HELD,
    says: 'transition_not_allowed',
    send: (deps: CommandDeps) =>
      assignRole(deps, ID, { role_key: 'homeowner', scope: { type: 'platform' }, reason: 'r' }),
  },
  {
    name: 'a proposed role',
    code: 'IDENTITY_ROLE_CHANGE_ALREADY_PROPOSED',
    says: 'already_proposed',
    send: (deps: CommandDeps) =>
      proposeChange(deps, { kind: 'assign', userId: ID, roleKey: 'ops_agent' }, 'r'),
  },
  {
    name: 'a proposed end of a role',
    code: 'IDENTITY_ROLE_CHANGE_ALREADY_PROPOSED',
    says: 'already_proposed',
    send: (deps: CommandDeps) => proposeChange(deps, { kind: 'revoke', assignmentId: ID }, 'r'),
  },
  {
    name: 'a proposed switch change',
    code: 'FEATURE_FLAG_ROLLOUT_ALREADY_PROPOSED',
    says: 'already_proposed',
    send: (deps: CommandDeps) => proposeRollout(deps, 'a-flag', 2, { kind: 'rollback' }, 'r'),
  },
  {
    name: 'a new support contact',
    code: 'BUSINESS_SETTING_CHANGE_ALREADY_OPEN',
    says: 'already_open',
    send: (deps: CommandDeps) => draftChange(deps, 2, undefined, 'r'),
  },
  {
    name: 'a proposed AI rollback',
    code: 'DIAGNOSIS_AI_ROLLOUT_ALREADY_PROPOSED',
    says: 'already_proposed',
    send: (deps: CommandDeps) =>
      proposeAiRollout(deps, ID, { kind: 'rollback', toRolloutId: OTHER }, 'r'),
  },
  {
    name: 'an entitlement',
    code: 'ECOSYSTEM_WRITE_CONFLICT',
    says: 'write_conflict',
    send: (deps: CommandDeps) => grantEntitlement(deps, ID, 'WEBHOOK_TEST', 'FIXTURE'),
  },
])('$name whose answer was lost', ({ code, details, says, send }) => {
  it('undone since: the next press does it again and is answered for what it did itself', async () => {
    const { deps, state, lose, up, keys } = await server(code, details);
    lose('all');
    expect((await send(deps)).ok).toBe(false);
    up();
    state.active = false;
    expect(await send(deps)).toEqual({ ok: true, data: { made: 2 }, replayed: false });
    expect(state.active).toBe(true);
    expect(new Set(keys).size).toBe(2);
  });

  it('still in force: the next press changes nothing, and the server says why', async () => {
    const { deps, state, lose, up } = await server(code, details);
    lose('all');
    await send(deps);
    up();
    const again = await send(deps);
    expect(again.ok).toBe(false);
    if (!again.ok) {
      expect(again.refusal).toMatchObject({ id: says, effect: 'refetch' });
      // it is in force, so what became of the first try is known
      expect(again.refusal.earlierUnknown).toBeUndefined();
    }
    expect(state.made).toBe(1);
  });

  it('asked for a fresh sign-in after a lost answer: that refusal does not settle it', async () => {
    const { deps, lose, up, sign } = await server(code, details);
    lose('all');
    await send(deps);
    up();
    sign(false);
    const refused = await send(deps);
    expect(refused.ok ? 'ok' : refused.refusal).toMatchObject({
      effect: 'step_up',
      earlierUnknown: true,
    });
  });

  it('refused with nothing lost, for a fresh sign-in: the next press is the same request', async () => {
    const { deps, state, keys, sign } = await server(code, details);
    sign(false);
    const refused = await send(deps);
    expect(refused.ok ? '' : refused.refusal.id).toBe('recent_sign_in');
    sign(true);
    expect(await send(deps)).toEqual({ ok: true, data: { made: 1 }, replayed: false });
    expect(state.made).toBe(1);
    expect(keys.length).toBeGreaterThan(1);
    expect(new Set(keys).size).toBe(1);
  });

  it('undone while the same press tries again: it is never sent under another key, and says that it is a replay', async () => {
    const { deps, state, lose, keys } = await server(code, details);
    lose('once');
    expect(await send(deps)).toEqual({ ok: true, data: { made: 1 }, replayed: true });
    expect(new Set(keys).size).toBe(1);
    expect(state).toEqual({ active: false, made: 1 });
  });
});

/** The mark of an unclear try: about the same thing whatever the reason or the version, else none. */
const OTHER_SET = { model_version_id: OTHER, prompt_version_id: ID, rule_version_id: ID };
const SET = { ...OTHER_SET, model_version_id: ID };
const role = (role_key: string, reason: string) =>
  ({ role_key, scope: { type: 'platform' }, reason }) as const;
const change = (enabled: boolean) => ({ kind: 'change', rules: [{ enabled }] }) as never;
type Send = (deps: CommandDeps) => Promise<{ ok: boolean; refusal?: { earlierUnknown?: true } }>;
const ABOUT: readonly (readonly [string, Send, Send, Send])[] = [
  [
    'a role',
    (d) => assignRole(d, ID, role('homeowner', 'r')),
    (d) => assignRole(d, ID, role('homeowner', 'reworded')),
    (d) => assignRole(d, ID, role('technician', 'r')),
  ],
  [
    'a proposed role',
    (d) => proposeChange(d, { kind: 'assign', userId: ID, roleKey: 'ops_agent' }, 'r'),
    (d) => proposeChange(d, { kind: 'assign', userId: ID, roleKey: 'ops_agent' }, 'reworded'),
    (d) => proposeChange(d, { kind: 'assign', userId: ID, roleKey: 'management' }, 'r'),
  ],
  [
    'a switch',
    (d) => proposeRollout(d, 'a-flag', 2, change(true), 'r'),
    (d) => proposeRollout(d, 'a-flag', 3, change(true), 'reworded'),
    (d) => proposeRollout(d, 'a-flag', 2, change(false), 'r'),
  ],
  [
    'a switch put back to the version before',
    (d) => proposeRollout(d, 'a-flag', 2, { kind: 'rollback' }, 'r'),
    (d) => proposeRollout(d, 'a-flag', 2, { kind: 'rollback' }, 'reworded'),
    (d) => proposeRollout(d, 'a-flag', 3, { kind: 'rollback' }, 'r'),
  ],
  [
    'an AI set',
    (d) => proposeAiRollout(d, ID, { kind: 'rollout', set: SET, evidenceReference: 'e' }, 'r'),
    (d) => proposeAiRollout(d, OTHER, { kind: 'rollout', set: SET, evidenceReference: 'f' }, 's'),
    (d) =>
      proposeAiRollout(d, ID, { kind: 'rollout', set: OTHER_SET, evidenceReference: 'e' }, 'r'),
  ],
  [
    'an AI rollback',
    (d) => proposeAiRollout(d, ID, { kind: 'rollback', toRolloutId: ID }, 'r'),
    (d) => proposeAiRollout(d, OTHER, { kind: 'rollback', toRolloutId: ID }, 'reworded'),
    (d) => proposeAiRollout(d, ID, { kind: 'rollback', toRolloutId: OTHER }, 'r'),
  ],
  [
    'an entitlement',
    (d) => grantEntitlement(d, ID, 'WEBHOOK_TEST', 'FIXTURE'),
    (d) => grantEntitlement(d, ID, 'WEBHOOK_TEST', 'REWORDED'),
    (d) => grantEntitlement(d, ID, 'INTEGRATION_ACTIVATED', 'FIXTURE'),
  ],
];

it.each(ABOUT)(
  '%s: the hint of an unclear try stays when the reason is reworded, and is never about another',
  async (_name, first, reworded, other) => {
    const { deps, lose, up, sign } = await server('ANY');
    lose('all');
    await first(deps);
    up();
    sign(false);
    expect((await reworded(deps)).refusal?.earlierUnknown).toBe(true);
    expect((await other(deps)).refusal?.earlierUnknown).toBeUndefined();
    expect((await first(deps)).refusal?.earlierUnknown).toBe(true);
  },
);

it('an entitlement that is there after an earlier try without an answer: that try may have written it', async () => {
  const { deps, lose, up } = await server('ECOSYSTEM_WRITE_CONFLICT');
  const press = async () => {
    const answer = await grantEntitlement(deps, ID, 'WEBHOOK_TEST', 'FIXTURE');
    if (answer.ok) throw new Error('expected a refusal');
    return ecosystemRefusalCopy(answer.refusal);
  };
  lose('all');
  await press();
  up();
  expect((await press()).body).toContain(
    'An earlier try had no clear answer and may have written it.',
  );
  // what became of that try is known from here on
  expect(await press()).toEqual(ecosystemCopy('write_conflict'));
});

it('a role the account holds already is named as the reason', async () => {
  const { deps, state } = await server('IDENTITY_TRANSITION_NOT_ALLOWED', ROLE_HELD);
  state.active = true;
  const answer = await assignRole(deps, ID, {
    role_key: 'homeowner',
    scope: { type: 'platform' },
    reason: 'r',
  });
  expect(answer.ok ? '' : answer.refusal.because).toBe('The account has this role already.');
});
