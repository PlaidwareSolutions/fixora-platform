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

  test('the events entry exports only the consumed event types: published events arrive with FIX-ECO-004', async () => {
    const events = await import('./events.js');
    expect(Object.keys(events)).toEqual(['CONSUMED_EVENT_TYPES']);
    // G-ECO-DEL-1 (reporting half): the held report is the one consumer so far
    expect(events.CONSUMED_EVENT_TYPES).toEqual({
      ACCOUNT_ERASURE_REQUESTED: 'fixora.customer_identity.account_erasure_requested',
    });
  });

  test('the application entry exports the compositions, permissions, errors and names, nothing else', async () => {
    const application = await import('./application.js');
    // FIX-ECO-002: the command and query composition, its permissions, error lists, retention
    // operation, inbound recorder names and the transition sink join the worker composition
    expect(Object.keys(application).sort()).toEqual([
      'ACCOUNT_ERASURE_HELD_ACTION',
      'ACCOUNT_ERASURE_HELD_REPORT',
      'ECOSYSTEM_AGGREGATE_OPERATION_CLASS_ID',
      'ECOSYSTEM_AGGREGATE_OPERATION_RETENTION',
      'ECOSYSTEM_ENTITLEMENT_CHANGE',
      'ECOSYSTEM_ERRORS',
      'ECOSYSTEM_EXTERNAL_IDENTIFIER_MAP',
      'ECOSYSTEM_HELD_REPORT_CONSUMER',
      'ECOSYSTEM_HELD_REPORT_INTENT_CLAIM',
      'ECOSYSTEM_INTEGRATION_CONFIGURE',
      'ECOSYSTEM_INTEGRATION_READ',
      'ECOSYSTEM_INTEGRATION_STATE_CHANGE',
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
      'PENDING_TRANSITION_SINK',
      'composeEcosystemApplication',
      'createEcosystemAggregateOperationRetention',
      'createEcosystemWorker',
    ]);
  }, 30_000); // the first import of the application entry loads its whole graph (slow under a full run)
});
