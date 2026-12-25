import { type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import { SecretValue } from '@fixora/platform-config';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import type { AppError } from '@fixora/platform-errors';
import { createResendEmailProvider } from '@fixora/platform-notifications/resend';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  createEngagementWorker,
  composeEngagementApplication,
} from '../../contracts/application.js';
import { testChange } from '../../domain/state-machines/minted.test-support.js';
import {
  createNotification,
  newId,
  useTestDatabase,
} from '../../infrastructure/repositories/engagement.test-support.js';
import { notificationRepository } from '../../infrastructure/repositories/notification-repository.js';
import { handOffEmail } from './email-channel.js';
import { SETTINGS, actorOf, contracts, inContext } from './engagement-app.test-support.js';
import { STALE_SENT_ACTION } from './jobs.js';

/**
 * FIX-PROD-004 Part 2: an email provider that fails, rehearsed over the real sender (the Resend
 * adapter of `@fixora/platform-notifications`, its own time limit included), the real hand-off, the
 * real worker jobs and PostgreSQL (`docs/runbooks/messaging-provider-outage.md`). Only what stands
 * behind the provider's address is a stand-in on `127.0.0.1`: **no real provider is called**, and the
 * recipient is the provider's own simulator address.
 *
 * Test seam: no command can send an email while OD-W7-10 is open (every send is withheld), so each
 * notice is seeded `SENT` with one open attempt, as in `email-channel.integration.test.ts`; all that
 * follows is production code. That a failed notice leaves the business record alone is proved in
 * `apps/worker/src/engagement-delivery.integration.test.ts`.
 */
const ADDRESS = 'delivered@resend.dev';
const SENDER = actorOf('engagement.send-notification');
const WEBHOOK = actorOf('engagement.email-delivery-webhook');

/**
 * What stands behind the provider's address. `silent`: the message **is taken and sent**, the answer
 * never comes. `cut`: the same, and the connection breaks. `broken`: 500. `refusing`: 429.
 */
type Provider = 'answering' | 'silent' | 'cut' | 'broken' | 'refusing';

describe('FIX-PROD-004 Part 2: the email provider fails', () => {
  const { db, inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  let provider: Provider = 'answering';
  /** The `Idempotency-Key` of every request the provider took. */
  let requests: string[] = [];
  /** The provider's id of every message it sent, by request. */
  let sent: string[] = [];
  const held = new Set<ServerResponse>();
  const server = createServer((request, response) => {
    request.resume();
    requests.push(String(request.headers['idempotency-key']));
    if (provider === 'refusing') {
      response.writeHead(429).end();
      return;
    }
    if (provider === 'broken') {
      response.writeHead(500).end();
      return;
    }
    const id = `em_${newId()}`;
    sent.push(id);
    if (provider === 'silent') held.add(response);
    else if (provider === 'cut') request.socket.destroy();
    else
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id }));
  });
  let address = '';
  const lines = createMemorySink();
  let now = new Date(Date.now() + 60_000);

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    address = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/emails`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  beforeEach(() => {
    provider = 'answering';
    requests = [];
    sent = [];
    lines.clear();
    now = new Date(Date.now() + 60_000);
  });

  const deps = () => ({
    database: db(),
    logger: createLogger({
      identity: { service_name: 'fixora-worker', service_version: 't', environment: 'development' },
      sink: lines,
      level: 'debug',
    }),
    outbox: createOutbox({ contracts }),
    clock: () => now,
    contactFacts: {
      contactFacts: () =>
        Promise.resolve({ consent: 'GRANTED' as const, preference: 'ENABLED' as const }),
    },
    deliveryAddress: { deliveryAddress: () => Promise.resolve(ADDRESS) },
    emailChannel: {
      sender: createResendEmailProvider({
        apiKey: new SecretValue('test-key-not-real'),
        from: 'notices@example.test',
        appEnv: 'development',
        timeoutMs: 500,
        // the one change of the drill: the same request, to the stand-in's address
        fetch: (_provider, init) => fetch(address, init),
      }),
      limits: { daily: 1000, monthly: 1000 },
    },
  });
  const uow = <T>(work: (tx: Transaction) => Promise<T>) => inContext(() => inTx(work));

  /** An email notice handed to the channel as the send job hands it over. */
  async function notice(recipient = newId()): Promise<{ id: string; result: string }> {
    const seeded = await uow(async (tx) => {
      const created = await createNotification(tx, 'EMAIL', { recipientUserId: recipient });
      const queued = await notificationRepository.saveNotification(
        tx,
        testChange({ id: created.id, state: 'QUEUED' as const, version: created.version }),
      );
      const { deliveryAttempt, notificationVersion } =
        await notificationRepository.appendDeliveryAttempt(tx, created.id, queued.version, {
          attemptedAt: now,
        });
      await notificationRepository.saveNotification(
        tx,
        testChange({ id: created.id, state: 'SENT' as const, version: notificationVersion }),
      );
      return { id: created.id, attemptId: deliveryAttempt.id };
    });
    const { runtime } = composeEngagementApplication(deps());
    const result = await inContext(() =>
      handOffEmail(runtime, db(), {
        actor: SENDER,
        notificationId: seeded.id,
        deliveryAttemptId: seeded.attemptId,
      }),
    );
    return { id: seeded.id, result };
  }

  /** One run of each delivery job of the worker. */
  async function jobs(): Promise<void> {
    const worker = createEngagementWorker({
      ...deps(),
      jobs: SETTINGS.jobs,
      retry: SETTINGS.retry,
    });
    for (const job of [worker.sendNotificationJob, worker.retryDeliveryJob]) {
      await inContext(() =>
        job.run({
          signal: new AbortController().signal,
          correlationId: newId(),
          runBoundMs: 45_000,
          boundReached: () => false,
        }),
      );
    }
  }
  const fact = (kind: 'DELIVERED' | 'BOUNCED', providerMessageId: string) =>
    uow((tx) =>
      composeEngagementApplication(deps()).processEmailDeliveryWebhook(tx, {
        actor: WEBHOOK,
        providerMessageId,
        kind,
      }),
    );
  const facts = async (id: string) => {
    const { notification, attempts } = await uow(async (tx) => ({
      notification: await notificationRepository.loadNotification(tx, id),
      attempts: await notificationRepository.listDeliveryAttempts(tx, id),
    }));
    const events = await readOutboxEvents(db(), { aggregateId: id });
    const named = (name: string) => events.filter((event) => event.event_type.endsWith(name));
    return {
      state: notification?.state,
      ...(notification?.finalReason ? { reason: notification.finalReason } : {}),
      outcomes: attempts.map((attempt) => attempt.outcomeCode),
      delivered: named('.notification_delivered').length,
      // the final failure, the one that opens an Operations case (`escalate`)
      failed: named('.notification_failed').filter(
        (event) => (event.payload_json as { escalate?: boolean }).escalate === true,
      ).length,
    };
  };
  const toldAPerson = async (id: string): Promise<number> =>
    (await readAuditEvents(db(), { actorId: SENDER.id })).filter(
      (row) => row.resource_id === id && row.action === STALE_SENT_ACTION,
    ).length;

  test.each([
    ['takes the message and never answers', 'silent', 1],
    ['takes the message and the connection breaks', 'cut', 1],
    ['answers 500', 'broken', 0],
  ] as const)(
    'the provider %s: one message at most, never recorded as delivered, and a person is told once',
    async (_name, fault, messages) => {
      provider = fault;
      const n = await notice();
      expect(n.result).toBe('UNKNOWN');
      expect(
        lines.records
          .filter((line) => line.message === 'engagement email outcome unknown')
          .map((line) => line.error_code),
      ).toEqual(['PROVIDER_OUTCOME_UNKNOWN']);
      const open = { state: 'SENT', outcomes: [null], delivered: 0, failed: 0 };
      expect(await facts(n.id)).toEqual(open);

      // the provider is back and the jobs go on running: nothing is sent a second time
      provider = 'answering';
      await jobs();
      expect(await toldAPerson(n.id)).toBe(0);
      now = new Date(now.getTime() + SETTINGS.retry.staleSentAfterMs + 1_000);
      await jobs();
      await jobs();
      expect([requests.length, sent.length]).toEqual([1, messages]);
      expect(await toldAPerson(n.id)).toBe(1);
      expect(await facts(n.id)).toEqual(open);

      // Fixora never learned the message's id: a later report about it is refused, not guessed
      for (const id of sent) {
        const refused = await fact('DELIVERED', id).then(
          () => undefined,
          (error: unknown) => error as AppError,
        );
        expect(refused?.code).toBe('ENGAGEMENT_DELIVERY_FACT_UNMATCHED');
      }
      expect(await facts(n.id)).toEqual(open);
    },
    60_000,
  );

  test('the provider refuses (429): the notice ends failed for a person and is not sent again', async () => {
    provider = 'refusing';
    const n = await notice();
    expect(n.result).toBe('UNAVAILABLE');
    provider = 'answering';
    await jobs();
    now = new Date(now.getTime() + SETTINGS.retry.backoffMaxMs + 1_000);
    await jobs();
    expect([requests.length, sent.length]).toEqual([1, 0]);
    expect(await facts(n.id)).toEqual({
      state: 'FAILED_FINAL',
      // decided with no retry setting at all: the in-app one is never lent to an email
      reason: 'RETRY_POLICY_UNCONFIGURED',
      outcomes: ['FAILED_TRANSIENT'],
      delivered: 0,
      failed: 1,
    });
  }, 60_000);

  test('after the outage a new notice is sent once and delivered once, whatever the copies of the report', async () => {
    provider = 'silent';
    const lost = await notice();
    provider = 'answering';
    const n = await notice();
    expect(n.result).toBe('ACCEPTED');
    const id = sent.at(-1) ?? '';
    expect(await fact('DELIVERED', id)).toBe('APPLIED');
    expect(await fact('DELIVERED', id)).toBe('UNCHANGED');
    expect(await facts(n.id)).toMatchObject({ state: 'DELIVERED', delivered: 1, failed: 0 });
    expect(await facts(lost.id)).toMatchObject({ state: 'SENT', outcomes: [null], delivered: 0 });
    expect(requests).toHaveLength(2);
    expect(new Set(requests).size).toBe(2);
  }, 60_000);

  test('a message that bounces suppresses the person once, whatever the copies of the report', async () => {
    const recipient = newId();
    const n = await notice(recipient);
    const id = sent.at(-1) ?? '';
    expect(await fact('BOUNCED', id)).toBe('APPLIED');
    expect(await fact('BOUNCED', id)).toBe('UNCHANGED');
    await jobs();
    expect(await facts(n.id)).toMatchObject({ state: 'FAILED_FINAL', delivered: 0, failed: 1 });
    const { runtime } = composeEngagementApplication(deps());
    const suppressions = await uow((tx) => runtime.suppressions.listSuppressions(tx, recipient));
    expect(suppressions.map((s) => [s.channel, s.reasonCode])).toEqual([
      ['EMAIL', 'EMAIL_BOUNCED'],
    ]);
    expect(requests).toHaveLength(1);
  }, 60_000);
});
