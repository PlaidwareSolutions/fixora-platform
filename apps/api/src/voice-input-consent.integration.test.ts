import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createCustomerIdentityFacade } from '@fixora/domain-customer-identity';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type CallResult,
  type IdentityApi,
  PROVIDER,
  type Principal,
  activeUser,
  startIdentityApi,
} from './test-support/identity-api.js';
import { type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * FIX-ID-010 over HTTP, the real authoriser and PostgreSQL: a homeowner and a technician grant,
 * withdraw and grant again, each with its history and event, under a TEST wording; every composition
 * that ships is closed; and whoever granted can withdraw. Every answer is checked against
 * `contracts/api/openapi.yaml` by `call`.
 */
const WORDING = 'voice-input-test-1';
const BASE = '/api/v1/me/consents/voice_input';

const callsOf = (api: () => IdentityApi) => ({
  grant: (principal: Principal, body: unknown = { policy_or_terms_version: WORDING }) =>
    api().call({
      operationId: 'grantConsent',
      method: 'POST',
      path: `${BASE}/grant`,
      principal,
      body,
    }),
  withdraw: (principal: Principal, body: unknown = {}) =>
    api().call({
      operationId: 'withdrawConsent',
      method: 'POST',
      path: `${BASE}/withdraw`,
      principal,
      body,
    }),
  read: async (principal: Principal) =>
    (
      await api().call({
        operationId: 'getVoiceInputConsent',
        method: 'GET',
        path: '/api/v1/me/voice-input-consent',
        principal,
      })
    ).data,
  history: async (principal: Principal) =>
    (
      (
        await api().call({
          operationId: 'getConsentHistory',
          method: 'GET',
          path: '/api/v1/me/consents/history',
          principal,
        })
      ).data.history as { consent_type: string; status: string; policy_or_terms_version: string }[]
    ).map((row) => [row.consent_type, row.status, row.policy_or_terms_version]),
});
const brief = (answer: CallResult) => [answer.status, answer.code ?? answer.data.status];

describe('FIX-ID-010 under a test wording', { timeout: 60_000 }, () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const { grant, withdraw, read, history } = callsOf(a);
  let world: SupplyWorld;
  let technician: Person;

  const mayUse = (userId: string) =>
    createCustomerIdentityFacade({
      database: a().database,
      voiceInputWordingVersion: WORDING,
    }).mayUseVoiceInput(userId);
  const events = async (userId: string) =>
    (
      await a().admin.rows<{ event_type: string; type: string; version: string }>(
        `SELECT event_type, payload_json->>'consent_type' AS type, payload_json->>'policy_or_terms_version' AS version
         FROM platform.outbox_events WHERE payload_json->>'user_id' = $1 AND aggregate_type = 'Consent' ORDER BY occurred_at`,
        [userId],
      )
    ).map((row) => [row.event_type.split('.').at(-1), row.type, row.version]);

  beforeAll(async () => {
    api = await startIdentityApi({ voiceInputWordingVersion: WORDING });
    world = new SupplyWorld(a());
    await world.start();
    technician = (await world.company()).tech;
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });

  test.each(['a homeowner', 'a technician'])(
    '%s grants, withdraws and grants again, with the history and the events',
    async (who) => {
      const person = who === 'a technician' ? technician : await activeUser(a());
      expect(await read(person.principal)).toEqual({
        offered: true,
        current_version: WORDING,
        status: 'NOT_GRANTED',
      });
      expect(await mayUse(person.userId)).toBe(false);
      expect(brief(await grant(person.principal))).toEqual([200, 'GRANTED']);
      expect(await mayUse(person.userId)).toBe(true);
      expect(brief(await grant(person.principal))).toEqual([200, 'GRANTED']); // a repeat writes nothing
      expect(brief(await withdraw(person.principal))).toEqual([200, 'WITHDRAWN']);
      expect(await mayUse(person.userId)).toBe(false); // the next send is refused at once
      expect((await read(person.principal)).status).toBe('WITHDRAWN');
      expect(brief(await grant(person.principal))).toEqual([200, 'GRANTED']);
      expect(await mayUse(person.userId)).toBe(true);
      expect(await history(person.principal)).toEqual([
        ['voice_input', 'GRANTED', WORDING],
        ['voice_input', 'WITHDRAWN', WORDING],
        ['voice_input', 'GRANTED', WORDING],
      ]);
      expect(await events(person.userId)).toEqual([
        ['consent_granted', 'voice_input', WORDING],
        ['consent_withdrawn', 'voice_input', WORDING],
        ['consent_granted', 'voice_input', WORDING],
      ]);
    },
  );

  test('another wording, or none, is refused and writes nothing; one person never sees another', async () => {
    const person = await activeUser(a());
    for (const body of [{}, { policy_or_terms_version: 'voice-input-test-0' }]) {
      const refused = await grant(person.principal, body);
      expect(brief(refused)).toEqual([409, 'IDENTITY_CONSENT_WORDING_NOT_CURRENT']);
    }
    expect(await history(person.principal)).toEqual([]);
    const other = await activeUser(a());
    await grant(other.principal);
    expect((await read(person.principal)).status).toBe('NOT_GRANTED');
  });

  test('whoever granted can withdraw: without the homeowner role, and suspended; another wording sent with it is ignored', async () => {
    const withoutRole = await activeUser(a());
    await grant(withoutRole.principal);
    await world.sql('UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1', [
      withoutRole.userId,
    ]);
    // granting needs the role; reading (Z-131) and withdrawing do not
    expect(brief(await grant(withoutRole.principal))).toEqual([403, 'AUTH_FORBIDDEN']);
    expect(
      brief(await withdraw(withoutRole.principal, { policy_or_terms_version: 'some-other' })),
    ).toEqual([200, 'WITHDRAWN']);
    expect((await read(withoutRole.principal)).status).toBe('WITHDRAWN');
    const suspended = await activeUser(a());
    await grant(suspended.principal);
    await world.sql("UPDATE identity.users SET status = 'SUSPENDED' WHERE id = $1", [
      suspended.userId,
    ]);
    expect(await mayUse(suspended.userId)).toBe(false);
    expect(brief(await withdraw(suspended.principal))).toEqual([200, 'WITHDRAWN']);
    const stored = await world.sql<{ version: string }>(
      "SELECT policy_or_terms_version AS version FROM identity.consents WHERE user_id = ANY($1::uuid[]) AND status = 'WITHDRAWN'",
      [`{${withoutRole.userId},${suspended.userId}}`],
    );
    expect(stored.map((row) => row.version)).toEqual([WORDING, WORDING]);
  });

  /** The three reads of one's own consent, whole answers. */
  const reads = async (principal: Principal | undefined, query = '') => {
    const answers: (readonly [string, CallResult])[] = [];
    for (const [operationId, path] of [
      ['getEffectiveConsent', '/api/v1/me/consents'],
      ['getConsentHistory', '/api/v1/me/consents/history'],
      ['getVoiceInputConsent', '/api/v1/me/voice-input-consent'],
    ] as const) {
      const answer = await a().call({
        operationId,
        method: 'GET',
        path: `${path}${query}`,
        ...(principal === undefined ? {} : { principal }),
      });
      answers.push([operationId, answer]);
    }
    return answers;
  };
  const shown = async (principal: Principal | undefined, query = '') =>
    (await reads(principal, query)).map(([name, answer]) => [
      name,
      answer.status,
      answer.code ?? answer.data,
    ]);

  /** A registered, verified person whom nobody ever gave the homeowner role (no registration). */
  const personWithoutHomeowner = async (): Promise<Person> => {
    const principal = a().principal();
    const userId = randomUUID();
    await world.sql("INSERT INTO identity.users (id, status) VALUES ($1, 'PENDING_VERIFICATION')", [
      userId,
    ]);
    await world.sql("UPDATE identity.users SET status = 'ACTIVE' WHERE id = $1", [userId]);
    await world.sql('INSERT INTO identity.user_profiles (user_id) VALUES ($1)', [userId]);
    await world.sql(
      'INSERT INTO identity.auth_identity_references (user_id, provider, subject) VALUES ($1, $2, $3)',
      [userId, PROVIDER, principal.subject],
    );
    return { principal, userId };
  };
  const rolesOf = async (userId: string) =>
    (
      await world.sql<{ key: string }>(
        'SELECT r.key FROM identity.role_assignments ra JOIN identity.roles r ON r.id = ra.role_id WHERE ra.user_id = $1',
        [userId],
      )
    ).map((row) => row.key);

  test.each([
    { role: 'technician', inCompany: true },
    { role: 'platform_admin', inCompany: false },
  ] as const)(
    'Z-131: a person who only ever was $role reads and withdraws the own consents, and grants none',
    async ({ role, inCompany }) => {
      const person = await personWithoutHomeowner();
      if (inCompany) {
        await world.enroll(person, (await world.company()).id, role);
      } else {
        await world.sql(
          "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = $2",
          [person.userId, role],
        );
      }
      expect(await rolesOf(person.userId)).toEqual([role]);
      // what somebody with the role who never agreed is told, to the letter
      const never = await shown((await activeUser(a())).principal);
      expect(never.map(([, status]) => status)).toEqual([200, 200, 200]);
      expect(await shown(person.principal)).toEqual(never);
      expect(brief(await grant(person.principal))).toEqual([403, 'AUTH_FORBIDDEN']);
      // a consent that is there: given while the person had the role
      await world.sql(
        "INSERT INTO identity.consents (user_id, consent_type, scope, status, policy_or_terms_version, effective_at) VALUES ($1, 'voice_input', 'homeowner_account', 'GRANTED', $2, now())",
        [person.userId, WORDING],
      );
      expect((await read(person.principal)).status).toBe('GRANTED');
      expect(brief(await withdraw(person.principal))).toEqual([200, 'WITHDRAWN']);
      expect((await read(person.principal)).status).toBe('WITHDRAWN');
      expect(await history(person.principal)).toEqual([
        ['voice_input', 'GRANTED', WORDING],
        ['voice_input', 'WITHDRAWN', WORDING],
      ]);
    },
  );

  test('Z-131: the answer is always about the session: another person, named or not, never shows', async () => {
    const other = await activeUser(a());
    await grant(other.principal);
    const person = await personWithoutHomeowner();
    const own = await shown(person.principal);
    expect(own.map(([, status]) => status)).toEqual([200, 200, 200]);
    expect(JSON.stringify(own)).not.toContain('"GRANTED"');
    // an account with a consent, and an account that does not exist: one and the same answer
    for (const id of [other.userId, randomUUID()]) {
      expect(await shown(person.principal, `?user_id=${id}&userId=${id}`)).toEqual(own);
    }
    expect((await read(other.principal)).status).toBe('GRANTED');
    // signed in but not registered: refused alike, whatever is asked
    const unregistered = a().principal();
    for (const query of ['', `?user_id=${other.userId}`, `?user_id=${randomUUID()}`]) {
      for (const [name, answer] of await reads(unregistered, query)) {
        expect([name, answer.status]).toEqual([name, 403]);
        expect(JSON.stringify(answer.body)).not.toContain(other.userId);
      }
    }
    for (const [name, answer] of await reads(undefined)) {
      expect([name, answer.status]).toEqual([name, 401]);
    }
  });

  test('Z-131: a suspended and a closed account without the role read nothing', async () => {
    for (const status of ['SUSPENDED', 'CLOSED'] as const) {
      const person = await personWithoutHomeowner();
      await world.sql('UPDATE identity.users SET status = $2 WHERE id = $1', [
        person.userId,
        status,
      ]);
      for (const [name, answer] of await reads(person.principal)) {
        expect([name, ...brief(answer)]).toEqual([name, 403, 'AUTH_FORBIDDEN']);
      }
    }
  });
});

describe('FIX-ID-010 as it ships: not grantable, not offered', { timeout: 60_000 }, () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const { grant, withdraw, read, history } = callsOf(a);
  beforeAll(async () => {
    api = await startIdentityApi();
    a().authorizer.useReal();
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });

  test('a grant is refused whatever it names, and voice input is not offered', async () => {
    const person = await activeUser(a());
    for (const body of [
      {},
      { policy_or_terms_version: WORDING },
      { policy_or_terms_version: 'voice-input-not-for-release-1' },
    ]) {
      expect(brief(await grant(person.principal, body))).toEqual([
        409,
        'IDENTITY_CONSENT_NOT_OFFERED',
      ]);
    }
    expect(await read(person.principal)).toEqual({
      offered: false,
      current_version: null,
      status: 'NOT_GRANTED',
    });
    expect(await history(person.principal)).toEqual([]);
    // nothing to withdraw is said as it is for every other type
    expect(brief(await withdraw(person.principal))).toEqual([
      409,
      'IDENTITY_TRANSITION_NOT_ALLOWED',
    ]);
  });

  test('no deployable names a current wording: neither the code nor an environment key', () => {
    const apps = fileURLToPath(new URL('../../', import.meta.url));
    const skipped = ['node_modules', 'dist', '.next', 'test-results', 'coverage', '.turbo'];
    const naming: string[] = [];
    let read = 0;
    const walk = (directory: string): void => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) {
          if (!skipped.includes(entry.name)) walk(path);
        } else if (entry.isFile() && /\.(ts|tsx|mjs|js|json|yaml|yml|toml)$/.test(entry.name)) {
          read += 1;
          if (
            /voiceInputWordingVersion|VOICE_INPUT_WORDING|voice-input-not-for-release/.test(
              readFileSync(path, 'utf8'),
            )
          )
            naming.push(relative(apps, path));
        }
      }
    };
    walk(apps);
    expect(read).toBeGreaterThan(500);
    expect(naming.sort()).toEqual([
      'api/src/test-support/identity-api.ts',
      'api/src/voice-input-consent.integration.test.ts',
    ]);
  });
});
