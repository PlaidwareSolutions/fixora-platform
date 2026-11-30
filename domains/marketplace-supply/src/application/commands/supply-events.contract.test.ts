import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { findRepositoryRoot, loadEventContracts, validateEvent } from '@fixora/platform-events';
import { runWithContext } from '@fixora/platform-observability';
import { type OutboxEventInput, createOutbox } from '@fixora/platform-outbox';
import { createRecordingTransaction } from '@fixora/platform-outbox/testing';
import { describe, expect, test } from 'vitest';

import { SUPPLY_EVENTS } from '../../contracts/events.js';
import type { Contractor, Credential, Technician } from '../../domain/aggregates/model.js';
import type { TechnicianTransitionRecord } from '../../domain/state-machines/technician-operations.js';
import {
  contractorCreatedEvent,
  credentialExpiredEvent,
  credentialExpiringEvent,
  credentialRejectedEvent,
  credentialSubmittedEvent,
  credentialVerifiedEvent,
  insuranceRecordedEvent,
  serviceZoneChangedEvent,
  technicianActivatedEvent,
  technicianApprovedEvent,
  technicianAvailabilityChangedEvent,
  technicianCreatedEvent,
  technicianInvitedEvent,
  technicianSuspendedEvent,
} from './supply-events.js';

/*
 * FIX-SUP-004 AC-01 (decisions D-1 to D-5): the fourteen registered contracts load with the
 * repository's tree; every example validates and one missing a required field or carrying an unknown
 * one does not; the builders, over fixture records, pass the real outbox's validation (the same
 * `assertValidEvent` it runs before any statement); no payload schema admits a free-form string, so
 * no licence number, policy number, carrier, legal name, key or link can enter an event; and exactly
 * the fourteen events of specification section 9 are registered. Runs under `pnpm test:contract`.
 */

const root = findRepositoryRoot(process.cwd());
if (root === undefined) throw new Error('the repository root was not found');
const contracts = loadEventContracts({ repositoryRoot: root });
const contractsDir = join(root, 'contracts/events');
const registry = JSON.parse(readFileSync(join(contractsDir, 'registry.json'), 'utf8')) as {
  events: {
    constant: string;
    owner: string;
    status: string;
    payload_schema?: string;
    examples?: string;
    pii_classification?: string;
    retention_class?: string;
  }[];
};
const entries = registry.events.filter((entry) => entry.owner === 'marketplace-supply');
const readJson = (file: string): unknown =>
  JSON.parse(readFileSync(join(contractsDir, file), 'utf8'));

const CONFIDENTIAL = new Set([
  'CREDENTIAL_SUBMITTED',
  'CREDENTIAL_VERIFIED',
  'CREDENTIAL_REJECTED',
  'CREDENTIAL_EXPIRING',
  'CREDENTIAL_EXPIRED',
  'INSURANCE_RECORDED',
  'TECHNICIAN_SUSPENDED',
]);
const id = (): string => randomUUID();
const NOW = new Date('2026-11-08T16:00:00.000Z');
const LATER = new Date('2027-11-08T16:00:00.000Z');
const user = { type: 'user', id: id() } as const;
const SCAN = { type: 'system', id: 'bb920083-3971-4c53-a211-613f47f5d035' } as const;
const context = { actor: user, occurredAt: NOW };

const SENTINELS = [
  'LICENSE-SENTINEL-778',
  'POLICY-SENTINEL-112',
  'CARRIER-SENTINEL',
  'LEGAL-NAME-SENTINEL',
];

function contractor(): Contractor {
  return { id: id(), legalName: SENTINELS[3] ?? '', version: 1, createdAt: NOW, updatedAt: NOW };
}

function technician(status: Technician['status'], userId: string | null = id()): Technician {
  return {
    id: id(),
    contractorId: id(),
    userId,
    status,
    statusChangedAt: NOW,
    version: 3,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function credential(status: Credential['status'], overrides: Partial<Credential> = {}): Credential {
  return {
    id: id(),
    contractorId: id(),
    technicianId: id(),
    kind: 'LICENSE',
    credentialCode: 'FIXTURE_LICENSE',
    status,
    statusChangedAt: NOW,
    submittedAt: NOW,
    issuedAt: NOW,
    expiresAt: LATER,
    decidedAt: null,
    decidedByUserId: null,
    decisionReasonCode: null,
    version: 2,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

const record = (
  overrides: Partial<TechnicianTransitionRecord> = {},
): TechnicianTransitionRecord => ({
  operation: 'approveTechnician',
  technicianId: id(),
  versionRead: 2,
  from: 'REVIEW',
  to: 'APPROVED',
  decidedByUserId: id(),
  actorUserId: null,
  reasonCode: null,
  policyName: 'supply.fixture-policy',
  policyVersion: 3,
  ...overrides,
});

/** The fourteen builders over fixture records, as the commands and scans call them (D-1). */
function producerEvents(): readonly OutboxEventInput[] {
  const insurance = credential('SUBMITTED', {
    kind: 'INSURANCE',
    technicianId: null,
    credentialCode: 'FIXTURE_INSURANCE',
  });
  return [
    contractorCreatedEvent(context, contractor()),
    technicianInvitedEvent(context, technician('INVITED', null)),
    technicianCreatedEvent(context, technician('PROFILE_STARTED')),
    credentialSubmittedEvent(context, credential('SUBMITTED')),
    credentialVerifiedEvent(context, credential('VERIFIED')),
    credentialRejectedEvent(
      context,
      credential('REJECTED', { decisionReasonCode: 'FIXTURE_REASON', expiresAt: null }),
    ),
    credentialExpiringEvent({ actor: SCAN, occurredAt: NOW }, credential('EXPIRING')),
    credentialExpiredEvent({ actor: SCAN, occurredAt: NOW }, credential('EXPIRED')),
    insuranceRecordedEvent(context, insurance, {
      effectiveAt: NOW,
      // the detail record also holds a carrier and a policy number: neither may reach the event
      ...({ carrierName: SENTINELS[2], policyNumber: SENTINELS[1] } as object),
    }),
    technicianApprovedEvent(context, technician('APPROVED'), record()),
    technicianActivatedEvent(
      context,
      technician('ACTIVE'),
      record({ operation: 'activateTechnician', from: 'APPROVED', to: 'ACTIVE' }),
    ),
    technicianSuspendedEvent(
      context,
      technician('SUSPENDED'),
      record({
        operation: 'suspendTechnician',
        from: 'ACTIVE',
        to: 'SUSPENDED',
        reasonCode: 'FIXTURE_REASON',
        policyName: null,
        policyVersion: null,
      }),
    ),
    technicianAvailabilityChangedEvent(context, technician('ACTIVE'), {
      windowCount: 2,
      technicianVersion: 4,
    }),
    serviceZoneChangedEvent(context, {
      contractorId: id(),
      technicianId: null,
      zoneCount: 1,
      contractorVersion: 5,
    }),
  ];
}

describe('FIX-SUP-004: the registered Marketplace Supply event contracts', () => {
  test('AC-01: exactly the fourteen events of section 9 are registered, each with both fields', () => {
    expect(entries.map((entry) => entry.constant)).toEqual(
      SUPPLY_EVENTS.map((event) => event.constant),
    );
    expect(SUPPLY_EVENTS).toHaveLength(14);
    for (const entry of entries) {
      expect(entry.status).toBe('registered');
      // M-1: a credential code and a reason code are caller-typed, pattern-checked strings that could
      // carry personal data, so the events that hold one are CONFIDENTIAL; the rest are INTERNAL
      expect(entry.pii_classification).toBe(
        CONFIDENTIAL.has(entry.constant) ? 'CONFIDENTIAL' : 'INTERNAL',
      );
      expect(entry.retention_class).toBe('delivered-outbox-event');
      expect(entry.payload_schema).toMatch(/^marketplace-supply\/[a-z_]+\.v1\.schema\.json$/);
    }
  });

  test('the manifest publishes exactly the fourteen constants and consumes the four of section 10 and, since G-SUP-DEL-1, ACCOUNT_ERASURE_REQUESTED', () => {
    const manifest = readFileSync(join(root, 'domains/marketplace-supply/manifest.yaml'), 'utf8');
    const list = (key: string): string[] =>
      [
        ...(manifest.split(`\n${key}:\n`)[1]?.split(/\n\S/)[0] ?? '').matchAll(/^\s+- (\w+)$/gm),
      ].map((match) => match[1] ?? '');
    expect(list('publishes')).toEqual(SUPPLY_EVENTS.map((event) => event.constant));
    expect(list('consumes')).toEqual([
      'POLICY_VERSION_ACTIVATED',
      'CLAIM_OPENED',
      'ELIGIBILITY_BLOCK_CREATED',
      'ELIGIBILITY_BLOCK_CLEARED',
      // G-SUP-DEL-1 (reporting half): the held report of the account-deletion run
      'ACCOUNT_ERASURE_REQUESTED',
    ]);
  });

  test('every example validates, and a required field removed or an extra field is refused', () => {
    for (const entry of entries) {
      const examples = readJson(entry.examples ?? '') as Record<string, unknown>[];
      expect(examples.length).toBeGreaterThan(0);
      for (const example of examples) {
        expect(validateEvent(contracts, example).ok, entry.constant).toBe(true);
        const payload = example.payload as Record<string, unknown>;
        for (const field of Object.keys(payload)) {
          const without = Object.fromEntries(Object.entries(payload).filter(([k]) => k !== field));
          expect(validateEvent(contracts, { ...example, payload: without }).ok).toBe(false);
        }
        expect(validateEvent(contracts, { ...example, payload: { ...payload, extra: 1 } }).ok).toBe(
          false,
        );
      }
    }
  });

  test('AC-01: the fourteen builders pass the real outbox validation and append once each', async () => {
    const events = producerEvents();
    expect(events.map((event) => event.event_type)).toEqual(
      SUPPLY_EVENTS.map((event) => event.eventType),
    );
    const outbox = createOutbox({ contracts });
    for (const event of events) {
      const recording = createRecordingTransaction({ rowCount: 1 });
      const stored = await runWithContext(
        { correlation_id: randomUUID(), request_id: randomUUID() },
        () => outbox.append(recording.tx, event),
      );
      expect(recording.calls).toHaveLength(1);
      expect(stored.metadata.producer).toBe('marketplace-supply');
      expect(stored.market_id).toBeNull();
    }
  });

  test('redaction: no licence number, policy number, carrier or legal name reaches a payload', () => {
    const text = JSON.stringify(producerEvents());
    for (const sentinel of SENTINELS) expect(text).not.toContain(sentinel);
  });

  test('no payload schema admits a free-form string', () => {
    for (const entry of entries) {
      const schema = readJson(entry.payload_schema ?? '') as {
        properties: Record<string, Record<string, unknown>>;
      };
      for (const [name, property] of Object.entries(schema.properties)) {
        const strings = JSON.stringify(property);
        if (!strings.includes('"string"')) continue;
        const bounded =
          property.format === 'uuid' ||
          property.format === 'date-time' ||
          property.enum !== undefined ||
          property.pattern !== undefined;
        expect(bounded, `${entry.constant}.${name}`).toBe(true);
      }
    }
  });

  test('a builder refuses a record of the wrong state (it fails closed, the command rolls back)', () => {
    expect(() => technicianInvitedEvent(context, technician('PROFILE_STARTED'))).toThrow(TypeError);
    expect(() => technicianCreatedEvent(context, technician('PROFILE_STARTED', null))).toThrow(
      TypeError,
    );
    expect(() => credentialVerifiedEvent(context, credential('VERIFYING'))).toThrow(TypeError);
    expect(() => credentialRejectedEvent(context, credential('REJECTED'))).toThrow(TypeError);
    expect(() => credentialExpiredEvent(context, credential('EXPIRING'))).toThrow(TypeError);
    expect(() =>
      insuranceRecordedEvent(context, credential('SUBMITTED'), { effectiveAt: NOW }),
    ).toThrow(TypeError);
    expect(() =>
      technicianSuspendedEvent(context, technician('SUSPENDED'), record({ reasonCode: null })),
    ).toThrow(TypeError);
  });
});
