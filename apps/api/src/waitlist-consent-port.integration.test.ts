import { randomUUID } from 'node:crypto';

import { createCustomerIdentityFacade } from '@fixora/domain-customer-identity';
import {
  type WaitlistConsentPort,
  createStaticWaitlistConsent,
} from '@fixora/domain-home-intelligence/application';
import { SecretValue } from '@fixora/platform-config';
import { createDatabase } from '@fixora/platform-database';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createWaitlistConsentAdapter } from './composition/waitlist-consent.js';
import { allow, homeRowCounts } from './test-support/home-api.js';
import {
  type IdentityApi,
  activeUser,
  startIdentityApi,
  testDatabaseUrl,
} from './test-support/identity-api.js';

/**
 * The port contract pattern of ADR-0011 (Verification, "Port contract tests" and "Pools"; FIX-HOME-006
 * D8, D9; AC-16): one behaviour suite for Home Intelligence's waitlist-consent port, run against the
 * consumer's fake (`createStaticWaitlistConsent`) and against the real composition-root adapter over
 * Customer & Identity's facade with PostgreSQL. The real adapter runs on a decision pool of ONE
 * connection with a short acquire bound, so a call that needed a second connection while holding
 * one would time out (P2: a facade reached through a port makes no further call). A later port
 * copies this file's shape: the shared cases in `contract`, one `describe` per implementation.
 */

const ACQUIRE_BOUND_MS = 300;

interface Subject {
  readonly port: WaitlistConsentPort;
  newUser(): Promise<string>;
  grant(userId: string): Promise<void>;
  withdraw(userId: string): Promise<void>;
  /** A port of the same implementation whose provider fails. */
  failing(): Promise<WaitlistConsentPort>;
}

function contract(name: string, subject: () => Subject): void {
  describe(`waitlist-consent port contract: ${name}`, () => {
    test('a user who never granted the waitlist consent is NOT_GRANTED', async () => {
      const s = subject();
      expect(await s.port.readWaitlistConsent(await s.newUser())).toBe('NOT_GRANTED');
    });

    test('granted is GRANTED; withdrawn is NOT_GRANTED; each read sees current data', async () => {
      const s = subject();
      const user = await s.newUser();
      await s.grant(user);
      expect(await s.port.readWaitlistConsent(user)).toBe('GRANTED');
      await s.withdraw(user);
      expect(await s.port.readWaitlistConsent(user)).toBe('NOT_GRANTED');
      await s.grant(user);
      expect(await s.port.readWaitlistConsent(user)).toBe('GRANTED');
    });

    test("one user's consent says nothing of another's", async () => {
      const s = subject();
      const granted = await s.newUser();
      const other = await s.newUser();
      await s.grant(granted);
      expect(await s.port.readWaitlistConsent(other)).toBe('NOT_GRANTED');
    });

    test('a failing provider rejects: the answer is unknown, never NOT_GRANTED or GRANTED', async () => {
      const s = subject();
      const user = await s.newUser();
      await s.grant(user);
      await expect((await s.failing()).readWaitlistConsent(user)).rejects.toBeDefined();
    });
  });
}

// the consumer's fake ---------------------------------------------------------------------------

{
  const fake = createStaticWaitlistConsent();
  contract('the consumer fake', () => ({
    port: fake,
    newUser: () => Promise.resolve(randomUUID()),
    grant: (userId) => {
      fake.grant(userId);
      return Promise.resolve();
    },
    withdraw: (userId) => {
      fake.withdraw(userId);
      return Promise.resolve();
    },
    failing: () => {
      const broken = createStaticWaitlistConsent();
      broken.fail(new Error('provider down'));
      return Promise.resolve(broken);
    },
  }));
}

// the real adapter, on a decision pool of one connection ---------------------------------------------

describe('the real adapter over Customer & Identity on a one-connection decision pool', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let adapter: WaitlistConsentPort;

  beforeAll(async () => {
    api = await startIdentityApi({
      decisionPool: { max: 1, acquireTimeoutMs: ACQUIRE_BOUND_MS },
    });
    adapter = createWaitlistConsentAdapter(
      createCustomerIdentityFacade({ database: a().decision }),
    );
  });

  afterAll(async () => {
    await api?.close();
  });

  const command = (userId: string, name: 'grantConsent' | 'withdrawConsent') =>
    runWithContext({ correlation_id: randomUUID() }, () =>
      a().faults.transaction((tx) =>
        a().application.commands[name](tx, {
          actor: { type: 'user', userId },
          consentType: 'waitlist',
        }),
      ),
    ).then(() => undefined);

  contract('the real adapter (PostgreSQL)', () => ({
    port: adapter,
    newUser: async () => (await activeUser(a())).userId,
    grant: (userId) => command(userId, 'grantConsent'),
    withdraw: (userId) => command(userId, 'withdrawConsent'),
    failing: async () => {
      // a facade over a decision handle that is already closed: every read rejects
      const closed = createDatabase({
        lockWaitMs: 'none',
        config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
        logger: createLogger({
          identity: {
            service_name: 'fixora-api',
            service_version: 'test',
            environment: 'development',
          },
          sink: createMemorySink(),
        }),
        pool: { max: 1, acquireTimeoutMs: ACQUIRE_BOUND_MS },
      });
      await closed.close();
      return createWaitlistConsentAdapter(createCustomerIdentityFacade({ database: closed }));
    },
  }));

  test('P1, P2: with the one decision connection held, a read rejects within the acquire bound instead of waiting', async () => {
    const user = (await activeUser(a())).userId;
    await command(user, 'grantConsent');
    let outcome: unknown;
    let elapsed = 0;
    await a().decision.transaction(async () => {
      const started = performance.now();
      outcome = await adapter.readWaitlistConsent(user).catch((error: unknown) => error);
      elapsed = performance.now() - started;
    });
    expect(outcome).toBeInstanceOf(Error);
    expect((outcome as { code?: string }).code).toBe('DATABASE_UNAVAILABLE');
    expect(elapsed).toBeGreaterThanOrEqual(ACQUIRE_BOUND_MS - 50);
    expect(elapsed).toBeLessThan(ACQUIRE_BOUND_MS + 1500);
    // once the connection is free again, the same read answers
    expect(await adapter.readWaitlistConsent(user)).toBe('GRANTED');
  });

  test('P1, S6: a join whose consent read cannot get a decision connection fails closed with the retryable code and writes nothing', async () => {
    const created = await activeUser(a());
    await command(created.userId, 'grantConsent');
    allow(a(), [{ principal: created.principal, keys: ['waitlist.join'] }]);
    const before = await homeRowCounts(a().admin);
    let answer: Awaited<ReturnType<IdentityApi['call']>> | undefined;
    await a().decision.transaction(async () => {
      answer = await a().call({
        operationId: 'joinWaitlist',
        method: 'POST',
        path: '/api/v1/waitlist-entries',
        principal: created.principal,
        body: { postal_code: '99901' },
      });
    });
    expect(answer?.status).toBe(503);
    expect(answer?.code).toBe('HOME_WAITLIST_CONSENT_UNAVAILABLE');
    expect(await homeRowCounts(a().admin)).toEqual(before);
  });
});
