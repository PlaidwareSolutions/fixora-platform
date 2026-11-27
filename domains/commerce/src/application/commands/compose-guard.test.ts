import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { createScriptedPaymentProvider } from '@fixora/platform-payments/testing';
import { describe, expect, test } from 'vitest';

import {
  PENDING_TRANSITION_SINK,
  composeCommerceApplication,
} from '../../contracts/application.js';

/** Review MINOR-3 (G-COM-002-3): a provider is never composed with the pending transition sink. */
describe('composeCommerceApplication refuses a provider without a transition writer', () => {
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink: createMemorySink(),
  });
  const database = { transaction: () => Promise.reject(new Error('no database')) } as never;
  const { providers } = createScriptedPaymentProvider();

  test('providers with the default or the explicit pending sink are refused at start-up', () => {
    expect(() => composeCommerceApplication({ database, logger, providers })).toThrow(
      /needs a transition writer/,
    );
    expect(() =>
      composeCommerceApplication({
        database,
        logger,
        providers,
        transitions: PENDING_TRANSITION_SINK,
      }),
    ).toThrow(/needs a transition writer/);
  });

  test('no provider with the pending sink (every deployable today), and a provider with a writer, compose', () => {
    expect(() => composeCommerceApplication({ database, logger })).not.toThrow();
    expect(() =>
      composeCommerceApplication({
        database,
        logger,
        providers,
        transitions: { record: () => Promise.resolve() },
      }),
    ).not.toThrow();
  });
});
