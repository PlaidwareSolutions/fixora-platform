import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { createScriptedPaymentProvider } from '@fixora/platform-payments/testing';
import { describe, expect, test } from 'vitest';

import {
  PENDING_TRANSITION_SINK,
  composeCommerceApplication,
} from '../../contracts/application.js';

/**
 * Review MINOR-3 (G-COM-002-3): a provider is never composed with the pending transition sink.
 * FIX-COM-004 D-13: the outbox is required; without it (and without a test's own sink) the
 * composition refuses, so no deployable can drop the events silently.
 */
describe('composeCommerceApplication: the outbox writer and the provider guard', () => {
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink: createMemorySink(),
  });
  const database = { transaction: () => Promise.reject(new Error('no database')) } as never;
  const outbox = { append: () => Promise.resolve({}) };
  const { providers } = createScriptedPaymentProvider();

  test('no outbox and no sink is refused at start-up, with or without a provider', () => {
    expect(() => composeCommerceApplication({ database, logger })).toThrow(/outbox is required/);
    expect(() => composeCommerceApplication({ database, logger, providers })).toThrow(
      /outbox is required/,
    );
  });

  test('a provider with the explicit pending sink is refused at start-up', () => {
    expect(() =>
      composeCommerceApplication({
        database,
        logger,
        providers,
        transitions: PENDING_TRANSITION_SINK,
      }),
    ).toThrow(/needs a transition writer/);
  });

  test('review MINOR-1: with a provider only the OUTBOX writer or a TEST sink is admitted', () => {
    for (const kind of ['PENDING', 'OTHER', undefined]) {
      expect(
        () =>
          composeCommerceApplication({
            database,
            logger,
            providers,
            transitions: { kind, record: () => Promise.resolve() } as never,
          }),
        String(kind),
      ).toThrow(/needs a transition writer/);
    }
  });

  test('the outbox composes the OUTBOX writer, with or without a provider', () => {
    const app = composeCommerceApplication({ database, logger, outbox });
    expect(app.transitionSink.kind).toBe('OUTBOX');
    expect(app.transitionSink).not.toBe(PENDING_TRANSITION_SINK);
    expect(
      composeCommerceApplication({ database, logger, outbox, providers }).transitionSink.kind,
    ).toBe('OUTBOX');
  });

  test('a test sink composes; the application exposes the eight consumers and the sweep', () => {
    const app = composeCommerceApplication({
      database,
      logger,
      providers,
      transitions: { kind: 'TEST', record: () => Promise.resolve() },
    });
    expect(app.consumers.map((c) => c.name)).toEqual([
      'commerce.scope-confirmed',
      'commerce.scope-change-approved',
      'commerce.work-completed',
      'commerce.customer-signed-off',
      'commerce.claim-opened',
      'commerce.claim-closed',
      'commerce.eligibility-block-created',
      'commerce.work-order-cancelled',
    ]);
    expect(typeof app.jobs.reconcilePayments).toBe('function');
  });
});
