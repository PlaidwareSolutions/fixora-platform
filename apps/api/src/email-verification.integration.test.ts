import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadEventContracts, systemActorId } from '@fixora/platform-events';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  EMAIL_VERIFICATION_ACTOR_KEY,
  composeCustomerIdentity,
} from './composition/customer-identity.js';
import { type IdentityApi, register, startIdentityApi } from './test-support/identity-api.js';

/**
 * ADR-0014 decision 4 against the real PostgreSQL (FIX-HO-001): a `PENDING_VERIFICATION` account
 * becomes `ACTIVE` exactly once, through `VerifyUser`, audited as the registered system actor
 * `identity.email-verification`. The composition is the production one: no test registry override.
 */
describe('FIX-HO-001 email verification step (ADR-0014 decision 4)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };

  beforeAll(async () => {
    api = await startIdentityApi();
  });
  afterAll(async () => {
    await api?.close();
  });

  const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const compose = () =>
    composeCustomerIdentity({
      database: a().faults,
      logger: createLogger({
        identity: {
          service_name: 'fixora-api',
          service_version: 'test',
          environment: 'development',
        },
        sink: createMemorySink(),
        level: 'warn',
      }),
      telemetry: NOOP_TELEMETRY,
      outbox: createOutbox({ contracts: loadEventContracts({ repositoryRoot }) }),
    });

  // the pipeline runs the step inside the request's context; a test supplies one
  const inRequest = <T>(run: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID() }, run);

  const statusOf = async (userId: string): Promise<{ status: string; version: number }> => {
    const rows = await a().admin.rows<{ status: string; version: number }>(
      'SELECT status, version FROM identity.users WHERE id = $1',
      [userId],
    );
    const row = rows[0];
    if (row === undefined) throw new Error('no such user');
    return row;
  };

  test('verifies a pending account once, audited as the email-verification system actor', async () => {
    const composition = compose();
    const registered = await register(a());
    expect((await statusOf(registered.userId)).status).toBe('PENDING_VERIFICATION');
    const identity = { provider: 'fake', subject: registered.principal.subject };
    const pending = await composition.actorResolver.resolve(identity, new AbortController().signal);
    expect(pending).toMatchObject({ kind: 'user', status: 'PENDING_VERIFICATION' });

    const verified = await inRequest(() =>
      composition.accountVerifier.verify({
        identity,
        actor: pending,
        signal: new AbortController().signal,
      }),
    );
    expect(verified).toEqual({ kind: 'user', id: registered.userId, status: 'ACTIVE' });
    const after = await statusOf(registered.userId);
    expect(after.status).toBe('ACTIVE');

    const audit = await a().admin.rows<{ actor_type: string; actor_id: string; action: string }>(
      "SELECT actor_type, actor_id, action FROM platform.audit_events WHERE action = 'identity.user.verify' AND resource_id = $1",
      [registered.userId],
    );
    expect(audit).toEqual([
      {
        actor_type: 'system',
        actor_id: systemActorId(EMAIL_VERIFICATION_ACTOR_KEY),
        action: 'identity.user.verify',
      },
    ]);

    // idempotent: an ACTIVE account is left alone, a stale PENDING view changes nothing more
    const again = await inRequest(() =>
      composition.accountVerifier.verify({
        identity,
        actor: pending,
        signal: new AbortController().signal,
      }),
    );
    expect(again).toMatchObject({ kind: 'user', status: 'ACTIVE' });
    expect((await statusOf(registered.userId)).version).toBe(after.version);
  });
});
