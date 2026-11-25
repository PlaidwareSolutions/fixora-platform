import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { PENDING_TRANSITION_SINK } from '@fixora/domain-engagement/application';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import {
  IDENTITY_CHANNEL_KEYS,
  composeEngagementApplication,
  createEngagementContactFactsAdapter,
} from './engagement.js';

/**
 * FIX-ENG-002 plan D-5 and D-18: the composition adapter of Engagement's `ContactFacts` port reads
 * Customer & Identity through its PUBLIC facade only (never `./application`, never a repository) and
 * maps Engagement's channels to Customer & Identity's channel keys in one place.
 */
describe('the ContactFacts adapter', () => {
  test('it imports only the Customer & Identity facade and the Engagement application entry', () => {
    const source = readFileSync(fileURLToPath(new URL('./engagement.ts', import.meta.url)), 'utf8');
    const specifiers = [...source.matchAll(/from '([^']+)'/g)].map((m) => m[1]).sort();
    expect(specifiers).toEqual([
      '@fixora/domain-customer-identity',
      '@fixora/domain-engagement/application',
    ]);
  });

  test('channels map to in_app and email; the answer passes through as consent and preference only', async () => {
    expect(IDENTITY_CHANNEL_KEYS).toEqual({ IN_APP: 'in_app', EMAIL: 'email' });
    const asked: unknown[] = [];
    const adapter = createEngagementContactFactsAdapter({
      getContactFacts: (userId, request) => {
        asked.push([userId, request]);
        return Promise.resolve({
          userId,
          channel: request.channel,
          topic: request.topic,
          consent: 'GRANTED',
          preference: 'NOT_SET',
        });
      },
    });
    const userId = '20000000-0000-4000-8000-000000000002';
    expect(
      await adapter.contactFacts({ userId, channel: 'IN_APP', topic: 'service_updates' }),
    ).toEqual({ consent: 'GRANTED', preference: 'NOT_SET' });
    await adapter.contactFacts({ userId, channel: 'EMAIL', topic: 'account_notices' });
    expect(asked).toEqual([
      [userId, { channel: 'in_app', topic: 'service_updates' }],
      [userId, { channel: 'email', topic: 'account_notices' }],
    ]);
  });

  test('a facade rejection propagates (the command reads it as unavailable)', async () => {
    const adapter = createEngagementContactFactsAdapter({
      getContactFacts: () => Promise.reject(new Error('the decision pool refused')),
    });
    await expect(
      adapter.contactFacts({
        userId: '20000000-0000-4000-8000-000000000002',
        channel: 'IN_APP',
        topic: 'service_updates',
      }),
    ).rejects.toThrow('the decision pool refused');
  });

  test('FIX-ENG-004 D-3: the composed application writes its transitions through the outbox, and refuses to compose without one', () => {
    const logger = createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: createMemorySink(),
    });
    const app = composeEngagementApplication({
      logger,
      outbox: { append: () => Promise.resolve() } as never,
    });
    expect(app.transitionSink.kind).toBe('OUTBOX');
    expect(app.transitionSink).not.toBe(PENDING_TRANSITION_SINK);
    expect(() => composeEngagementApplication({ logger })).toThrow(/outbox is required/);
  });
});
