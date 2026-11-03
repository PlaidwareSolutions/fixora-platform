import { randomUUID } from 'node:crypto';

import { runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { allow } from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  activeUser,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * ADR-0011 Verification, "Pools" (P1; FIX-HOME-006 D7, D9; AC-18): more concurrent mutating requests
 * than the request pool holds, each making a port call (`JoinWaitlist` reads the consent through
 * the port on the decision pool while it holds its request connection). The request pool has four
 * connections, the decision pool one with an acquire bound shorter than each decision read holds
 * its connection, so requests queue on both pools and a waiter on the decision pool times out. No request may hang: each one completes, or
 * fails with a retryable code (the consent read's acquire timeout, or the request deadline), and
 * none outlives the deadline plus the acquire bound. A timing test, so the slack is generous and the
 * outcome set is closed: a hang cannot pass it.
 */

const REQUESTS = 12;
const REQUEST_POOL = 4;
const DEADLINE_MS = 2500;
const ACQUIRE_BOUND_MS = 150;
const DECISION_HOLD_MS = 200;
const SLACK_MS = 1500;
const RETRYABLE = new Set(['HOME_WAITLIST_CONSENT_UNAVAILABLE', 'API_REQUEST_TIMEOUT']);

describe('P1 pool saturation: concurrent joins over a small request pool and a one-connection decision pool', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const users: { principal: Principal; userId: string }[] = [];

  beforeAll(async () => {
    api = await startIdentityApi({
      requestTimeoutMs: DEADLINE_MS,
      requestPool: { max: REQUEST_POOL },
      decisionPool: { max: 1, acquireTimeoutMs: ACQUIRE_BOUND_MS },
      decisionDelayMs: DECISION_HOLD_MS,
    });
    for (let index = 0; index < REQUESTS; index += 1) {
      const created = await activeUser(a());
      await runWithContext({ correlation_id: `fixture-consent-${randomUUID()}` }, () =>
        a().faults.transaction((tx) =>
          a().application.commands.grantConsent(tx, {
            actor: { type: 'user', userId: created.userId },
            consentType: 'waitlist',
          }),
        ),
      );
      users.push({ principal: created.principal, userId: created.userId });
    }
    allow(
      a(),
      users.map((user) => ({ principal: user.principal, keys: ['waitlist.join'] })),
    );
  }, 60_000);

  afterAll(async () => {
    await api?.close();
  });

  test(`${String(REQUESTS)} joins against a request pool of ${String(REQUEST_POOL)}: each completes or fails retryably, none outlives the deadline plus the acquire bound`, async () => {
    expect(REQUESTS).toBeGreaterThan(REQUEST_POOL);
    const outcomes = await Promise.all(
      users.map(async (user): Promise<{ result: CallResult; ms: number; userId: string }> => {
        const started = performance.now();
        const result = await a().call({
          operationId: 'joinWaitlist',
          method: 'POST',
          path: '/api/v1/waitlist-entries',
          principal: user.principal,
          body: { postal_code: '99950' },
        });
        return { result, ms: performance.now() - started, userId: user.userId };
      }),
    );
    for (const { result, ms } of outcomes) {
      expect(ms).toBeLessThan(DEADLINE_MS + ACQUIRE_BOUND_MS + SLACK_MS);
      if (result.status === 201 || result.status === 200) continue;
      expect(result.status).toBe(503);
      expect(RETRYABLE.has(result.code ?? ''), String(result.code)).toBe(true);
      expect((result.body.error as { retryable: boolean }).retryable).toBe(true);
    }
    // both paths ran: some joins got the decision connection, and some waited past the bound
    const statuses = outcomes.map((outcome) => outcome.result.status);
    expect(statuses.filter((status) => status === 201).length).toBeGreaterThan(0);
    expect(statuses.filter((status) => status === 503).length).toBeGreaterThan(0);

    // let any transaction that outlived its deadline finish, then check that nothing is partial: a
    // refused consent read wrote nothing; a success left exactly its entry
    await new Promise((resolve) => setTimeout(resolve, DEADLINE_MS));
    for (const { result, userId } of outcomes) {
      const rows = await a().admin.rows('SELECT 1 FROM home.waitlist_entries WHERE user_id = $1', [
        userId,
      ]);
      if (result.status === 201) expect(rows).toHaveLength(1);
      if (result.code === 'HOME_WAITLIST_CONSENT_UNAVAILABLE') expect(rows).toHaveLength(0);
      expect(rows.length).toBeLessThanOrEqual(1);
    }
  }, 60_000);
});
