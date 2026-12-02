import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import * as publicContract from './public.js';

const strip = (file: string): string =>
  readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    '',
  );

describe('FIX-ECO-001 public contract surface (AC-5, AC-6)', () => {
  test('the runtime exports are the closed vocabularies and nothing else', () => {
    expect(Object.keys(publicContract).sort()).toEqual([
      'CREDENTIAL_PURPOSES',
      'ENTITLEMENT_KEYS',
      'EXTERNAL_SUBJECT_TYPES',
      'INTEGRATION_STATES',
      'WEBHOOK_DELIVERY_STATES',
    ]);
  });

  test('the source names no repository, row, SQL, Transaction or infrastructure module', () => {
    expect(strip('./public.ts')).not.toMatch(
      /Repository|Transaction|infrastructure|\bRow\b|\.sql\b|platform-database/,
    );
  });

  test('the source exports no credential reference, variable name, endpoint address or external id', () => {
    expect(strip('./public.ts')).not.toMatch(
      /CredentialReference|VariableName|Secret|Url\b|Endpoint\b|ExternalId\b/,
    );
  });

  test('no DTO is published on the public entry: FIX-ECO-002 DTOs stay on the application entry', () => {
    expect(strip('./public.ts')).not.toMatch(/Dto\b|dto\.js/);
  });

  test('the events entry exports the eight published events (FIX-ECO-004) and the consumed event types', async () => {
    const events = await import('./events.js');
    expect(Object.keys(events).sort()).toEqual([
      'CONSUMED_EVENT_TYPES',
      'ECOSYSTEM_EVENTS',
      'ECOSYSTEM_EVENT_AGGREGATES',
      'ECOSYSTEM_PRODUCER',
      'EXTERNAL_CATALOG_SYNCED',
      'EXTERNAL_IDENTIFIER_MAPPED',
      'INTEGRATION_ACTIVATED',
      'INTEGRATION_CONFIGURED',
      'INTEGRATION_DEGRADED',
      'INTEGRATION_DISABLED',
      'PARTNER_CREATED',
      'WEBHOOK_DELIVERY_FAILED',
    ]);
    expect(events.ECOSYSTEM_EVENTS.map((e) => e.eventType)).toEqual([
      'fixora.ecosystem.partner_created',
      'fixora.ecosystem.integration_configured',
      'fixora.ecosystem.integration_activated',
      'fixora.ecosystem.integration_degraded',
      'fixora.ecosystem.integration_disabled',
      'fixora.ecosystem.external_identifier_mapped',
      'fixora.ecosystem.webhook_delivery_failed',
      'fixora.ecosystem.external_catalog_synced',
    ]);
    // G-ECO-DEL-1 (reporting half) and FIX-ECO-004 section 5 (the integration-health subset)
    expect(events.CONSUMED_EVENT_TYPES).toEqual({
      ACCOUNT_ERASURE_REQUESTED: 'fixora.customer_identity.account_erasure_requested',
      INTEGRATION_ACTIVATED: 'fixora.ecosystem.integration_activated',
      INTEGRATION_DEGRADED: 'fixora.ecosystem.integration_degraded',
      INTEGRATION_DISABLED: 'fixora.ecosystem.integration_disabled',
    });
  });

  test('the application entry exports the compositions, permissions, errors and names, nothing else', async () => {
    const application = await import('./application.js');
    // FIX-ECO-002: the command and query composition, its permissions, error lists, retention
    // operation, inbound recorder names and the transition sink join the worker composition;
    // FIX-ECO-004 adds the outbox writer, the delivery consumers, the jobs and the partner contract;
    // FIX-ECO-005 the attention resolution's audit action and its two permissions; FIX-MGMT-009
    // Part 2 the test delivery's audit action and event key
    expect(Object.keys(application).sort()).toEqual([
      'ACCOUNT_ERASURE_HELD_ACTION',
      'ACCOUNT_ERASURE_HELD_REPORT',
      'ATTENTION_RAISED_ACTION',
      'ATTENTION_RESOLVED_ACTION',
      'DELIVERY_CONSUMERS',
      'ECOSYSTEM_AGGREGATE_OPERATION_CLASS_ID',
      'ECOSYSTEM_AGGREGATE_OPERATION_RETENTION',
      'ECOSYSTEM_ATTENTION_ITEM_READ',
      'ECOSYSTEM_ATTENTION_ITEM_RESOLVE',
      'ECOSYSTEM_DELIVERIES_COUNTER',
      'ECOSYSTEM_ENTITLEMENT_CHANGE',
      'ECOSYSTEM_ERRORS',
      'ECOSYSTEM_EXTERNAL_IDENTIFIER_MAP',
      'ECOSYSTEM_HELD_REPORT_CONSUMER',
      'ECOSYSTEM_HELD_REPORT_INTENT_CLAIM',
      'ECOSYSTEM_INTEGRATION_CONFIGURE',
      'ECOSYSTEM_INTEGRATION_READ',
      'ECOSYSTEM_INTEGRATION_STATE_CHANGE',
      'ECOSYSTEM_JOBS',
      'ECOSYSTEM_JOB_SETTINGS',
      'ECOSYSTEM_PARTNER_CREATE',
      'ECOSYSTEM_PARTNER_READ',
      'ECOSYSTEM_PERMISSIONS',
      'ECOSYSTEM_RULE_ERRORS',
      'EVENT_OF_RECORD',
      'INBOUND_EVENT_TYPES',
      'INBOUND_RECORDED_ACTION',
      'INBOUND_WEBHOOK_ACTOR_KEY',
      'INTEGRATION_APPLICATION_ERRORS',
      'LIST_LIMIT',
      'NO_EVENT',
      'PARTNER_CONTRACT',
      'PARTNER_CONTRACT_VERSION',
      'PENDING_TRANSITION_SINK',
      'TEST_DELIVERY_REQUESTED_ACTION',
      'TEST_EVENT_KEY',
      'assertPartnerBody',
      'composeEcosystemApplication',
      'createEcosystemAggregateOperationRetention',
      'createEcosystemWorker',
      'createOutboxTransitionSink',
    ]);
  }, 30_000); // the first import of the application entry loads its whole graph (slow under a full run)
});
