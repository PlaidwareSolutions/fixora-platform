/**
 * Test support of `@fixora/api` (FIX-ID-002 decision D13): the domain compositions `apiRoutes`
 * takes, for the suites that read the composed route table (the contract test, the edge coverage
 * test, the route-table test) and never run a handler. The Customer & Identity application is
 * composed over a database whose every transaction rejects, so a handler that did run would fail
 * loudly instead of touching anything. Test-only: excluded from the build.
 */
import { createCustomerIdentityApplication } from '@fixora/domain-customer-identity/application';
import { createHomeIntelligenceApplication } from '@fixora/domain-home-intelligence/application';
import type { Database } from '@fixora/platform-database';
import { NOOP_TELEMETRY, createLogger, createMemorySink } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';

import type { ApiDomains } from '../routes/index.js';

const NO_DATABASE = Object.freeze({
  transaction: () => Promise.reject(new Error('the route-table stub runs no transaction')),
}) as unknown as Database;

// FIX-HOME-004 D5, FIX-ID-004 D6: the applications need an outbox; the stub's rejects like its database
const NO_OUTBOX = Object.freeze({
  append: () => Promise.reject(new Error('the route-table stub appends no event')),
}) as unknown as Outbox;

export function stubApiDomains(): ApiDomains {
  const logger = createLogger({
    identity: {
      service_name: 'fixora-api',
      service_version: 'test',
      environment: 'development',
    },
    sink: createMemorySink(),
  });
  return Object.freeze({
    customerIdentity: createCustomerIdentityApplication({
      database: NO_DATABASE,
      outbox: NO_OUTBOX,
      logger,
      telemetry: NOOP_TELEMETRY,
    }),
    homeIntelligence: Object.freeze({
      application: createHomeIntelligenceApplication({
        database: NO_DATABASE,
        outbox: NO_OUTBOX,
        logger,
        telemetry: NOOP_TELEMETRY,
      }),
      propertyAccess: () =>
        Promise.reject(new Error('the route-table stub reads no property access')),
    }),
  });
}
