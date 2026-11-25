import { money } from '@fixora/money';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { findRepositoryRoot, loadEventContracts, validateEvent } from '@fixora/platform-events';
import type { OutboxEventInput } from '@fixora/platform-outbox';
import { describe, expect, test } from 'vitest';

import { SERVICE_EVENTS, SERVICE_PRODUCER, WORK_COMPLETED } from '../../contracts/events.js';
import type {
  CompletionEvidence,
  CustomerSignoff,
  InstalledPart,
  ScopeChange,
  ScopeConfirmation,
  ScopeVersion,
  ServiceOutcome,
  TechnicianCompletion,
  TechnicianFinding,
  WorkOrder,
  WorkTask,
} from '../../domain/aggregates/model.js';
import { scopePrice } from '../../domain/value-objects/price.js';
import { MACHINES } from '../../domain/state-machines/transitions.js';
import { EVENT_OF_RECORD, NO_EVENT, createOutboxTransitionSink } from './outbox-sink.js';
import {
  completionEvidenceAttachedEvent,
  customerSignedOffEvent,
  partInstalledEvent,
  scopeChangeDecidedEvent,
  scopeChangeRequestedEvent,
  scopeConfirmedEvent,
  serviceOutcomeRecordedEvent,
  technicianFindingRecordedEvent,
  workCompletedEvent,
  workOrderAcceptedEvent,
  workOrderClosedEvent,
  workOrderCreatedEvent,
  workStartedEvent,
  workTaskCompletedEvent,
} from './service-events.js';

/**
 * FIX-SVC-004 (plan sections 3 and 4, D-1 to D-3): the fifteen events are registered with strict
 * payloads of identifiers, closed codes, counts and instants; every builder output is a valid
 * envelope once the outbox wraps it; the table from transition records to events is exhaustive.
 */
const here = dirname(fileURLToPath(import.meta.url));
const root = findRepositoryRoot(here);
if (root === undefined) throw new Error('no repository root');
const contracts = loadEventContracts({ repositoryRoot: root });
const id = (n: number) => `7a3b5c10-4d2e-4f60-8a1b-${String(n).padStart(12, '0')}`;
const T = new Date('2026-11-24T15:00:00.000Z');
const USER = { type: 'user' as const, id: id(90) };
const context = { actor: USER };

const workOrder = (state: WorkOrder['state']): WorkOrder => ({
  id: id(30),
  serviceRequestId: id(1),
  assignmentId: id(8),
  technicianId: id(7),
  state,
  stateChangedAt: T,
  version: 4,
  createdAt: T,
  updatedAt: T,
});
const finding: TechnicianFinding = {
  id: id(40),
  workOrderId: id(30),
  technicianId: id(7),
  sourceType: 'TECHNICIAN_CONFIRMED',
  description: 'NEEDLE free text that must never leave',
  observedAt: T,
  supersedesFindingId: null,
  createdAt: T,
};
const NEEDLE_PRICE = (() => {
  const outcome = scopePrice(
    [{ kind: 'LABOR', amount: money(7_777_777n, 'USD') }],
    money(7_777_777n, 'USD'),
  );
  if (!outcome.ok) throw new Error('fixture');
  return outcome.price;
})();
const version: ScopeVersion = {
  id: id(50),
  workOrderId: id(30),
  versionNumber: 1,
  basedOnScopeVersionId: null,
  workDescription: 'NEEDLE scope text',
  authoredByTechnicianId: id(7),
  createdAt: T,
  // FIX-SVC-006 D-9 (OD-SVC-006-01): the confirmed version is priced; no payload may carry it
  price: NEEDLE_PRICE,
};
const confirmation: ScopeConfirmation = {
  id: id(55),
  workOrderId: id(30),
  scopeVersionId: id(50),
  confirmedByTechnicianId: id(7),
  confirmedAt: T,
  createdAt: T,
};
const change = (status: ScopeChange['status']): ScopeChange => ({
  id: id(60),
  workOrderId: id(30),
  baseScopeVersionId: id(50),
  proposedScopeVersionId: id(51),
  requestedByTechnicianId: id(7),
  requestedAt: T,
  status,
  statusChangedAt: T,
  decidedByUserId: status === 'PENDING' ? null : id(20),
  decidedAt: status === 'PENDING' ? null : T,
  version: 2,
  createdAt: T,
  updatedAt: T,
});
const task: WorkTask = {
  id: id(70),
  workOrderId: id(30),
  scopeVersionId: id(50),
  description: 'NEEDLE task text',
  performedByTechnicianId: id(7),
  completedAt: T,
  createdAt: T,
};
const part: InstalledPart = {
  id: id(80),
  workOrderId: id(30),
  workTaskId: null,
  description: 'NEEDLE part text',
  manufacturer: 'NEEDLE maker',
  modelNumber: 'NEEDLE-MODEL',
  serialNumber: 'SN-NEEDLE-0042',
  quantity: 2,
  installedByTechnicianId: id(7),
  installedAt: T,
  supersedesInstalledPartId: null,
  createdAt: T,
};
const evidence: CompletionEvidence = {
  id: id(90),
  workOrderId: id(30),
  evidenceKind: 'AFTER',
  ownerDomain: 'service-execution',
  bucket: 'NEEDLE-bucket',
  objectKey: 'work-orders/NEEDLE/key',
  contentType: 'image/jpeg',
  sizeBytes: 2048,
  checksum: null,
  classification: 'RESTRICTED',
  retentionPolicy: 'SERVICE_RETENTION_UNDECIDED',
  deletionStatus: 'ACTIVE',
  uploadedBy: id(7),
  uploadedAt: T,
  verifiedAt: T,
  processingStatus: 'UPLOADED',
  version: 2,
  createdAt: T,
  updatedAt: T,
};
const completion: TechnicianCompletion = {
  id: id(100),
  workOrderId: id(30),
  completedByTechnicianId: id(7),
  completedAt: T,
  policyDecisionId: id(101),
  createdAt: T,
};
const signoff: CustomerSignoff = {
  id: id(110),
  workOrderId: id(30),
  technicianCompletionId: id(100),
  signedOffByUserId: id(20),
  recordedByUserId: id(22),
  signedOffAt: T,
  createdAt: T,
};
const outcome: ServiceOutcome = {
  id: id(120),
  workOrderId: id(30),
  outcomeCode: 'FIXTURE_OUTCOME',
  summary: 'NEEDLE summary',
  recordedByActorId: id(22),
  recordedAt: T,
  supersedesOutcomeId: null,
  createdAt: T,
};

const BUILT: readonly (readonly [string, OutboxEventInput])[] = [
  ['WORK_ORDER_CREATED', workOrderCreatedEvent(context, workOrder('CREATED'))],
  ['WORK_ORDER_ACCEPTED', workOrderAcceptedEvent(context, workOrder('TECH_REVIEW'))],
  ['TECHNICIAN_FINDING_RECORDED', technicianFindingRecordedEvent(context, finding)],
  [
    'SCOPE_CONFIRMED',
    scopeConfirmedEvent(context, workOrder('SCOPE_CONFIRMED'), confirmation, version),
  ],
  ['SCOPE_CHANGE_REQUESTED', scopeChangeRequestedEvent(context, change('PENDING'))],
  ['SCOPE_CHANGE_APPROVED', scopeChangeDecidedEvent(context, change('APPROVED'))],
  ['SCOPE_CHANGE_REJECTED', scopeChangeDecidedEvent(context, change('REJECTED'))],
  ['WORK_STARTED', workStartedEvent(context, workOrder('IN_PROGRESS'))],
  ['WORK_TASK_COMPLETED', workTaskCompletedEvent(context, task)],
  ['PART_INSTALLED', partInstalledEvent(context, part)],
  ['COMPLETION_EVIDENCE_ATTACHED', completionEvidenceAttachedEvent(context, evidence)],
  [
    'WORK_COMPLETED',
    workCompletedEvent(context, workOrder('COMPLETED'), completion, [evidence.id]),
  ],
  ['CUSTOMER_SIGNED_OFF', customerSignedOffEvent(context, signoff)],
  ['SERVICE_OUTCOME_RECORDED', serviceOutcomeRecordedEvent(context, outcome)],
  ['WORK_ORDER_CLOSED', workOrderClosedEvent(context, workOrder('CLOSED'))],
];

/** What the outbox does with an input: it adds the identity and the clock, then validates the whole envelope. */
const envelopeOf = (input: OutboxEventInput, payload: Record<string, unknown> = {}) => ({
  event_id: randomUUID(),
  event_type: input.event_type,
  event_version: input.event_version,
  aggregate_type: input.aggregate_type,
  aggregate_id: input.aggregate_id,
  occurred_at: input.occurred_at.toISOString(),
  recorded_at: new Date().toISOString(),
  actor_type: input.actor_type,
  actor_id: input.actor_id,
  market_id: input.market_id,
  correlation_id: randomUUID(),
  causation_id: input.causation_id,
  payload: { ...input.payload, ...payload },
  metadata: {
    producer: input.producer,
    schema: `${input.event_type}.v${String(input.event_version)}`,
  },
});

/** D-3 and Catalog section 17: the three events naming a homeowner by reference are CONFIDENTIAL. */
const CONFIDENTIAL = ['SCOPE_CHANGE_APPROVED', 'SCOPE_CHANGE_REJECTED', 'CUSTOMER_SIGNED_OFF'];

describe('FIX-SVC-004: the fifteen Service Execution events', () => {
  test('all fifteen are registered at version 1, owned by Service Execution, with the class and classification of the plan', () => {
    const raw = JSON.parse(readFileSync(`${root}/contracts/events/registry.json`, 'utf8')) as {
      events: {
        owner: string;
        constant: string;
        status: string;
        version: number;
        event_type: string;
        retention_class?: string;
        pii_classification?: string;
      }[];
    };
    const registered = raw.events.filter((e) => e.owner === SERVICE_PRODUCER);
    expect(registered.map((e) => e.constant)).toEqual(SERVICE_EVENTS.map((e) => e.constant));
    expect(registered).toHaveLength(15);
    for (const event of registered) {
      expect(event.status, event.constant).toBe('registered');
      expect(event.version, event.constant).toBe(1);
      expect(event.retention_class, event.constant).toBe('delivered-outbox-event');
      expect(event.pii_classification, event.constant).toBe(
        CONFIDENTIAL.includes(event.constant) ? 'CONFIDENTIAL' : 'INTERNAL',
      );
      expect(contracts.byType.get(event.event_type), event.constant).toBeDefined();
    }
  });

  test('every event has a builder here', () => {
    expect(BUILT.map(([name]) => name)).toEqual(SERVICE_EVENTS.map((e) => e.constant));
  });

  test.each(BUILT)(
    '%s: the builder output is a valid envelope of the registered contract',
    (name, input) => {
      expect(input.event_type).toBe(`fixora.service_execution.${name.toLowerCase()}`);
      expect(input.producer).toBe(SERVICE_PRODUCER);
      expect(input.market_id).toBeNull();
      expect(validateEvent(contracts, envelopeOf(input)).ok, name).toBe(true);
    },
  );

  test.each(BUILT)('%s: a field removed, or an extra field, is refused', (name, input) => {
    for (const key of Object.keys(input.payload)) {
      const without = Object.fromEntries(Object.entries(input.payload).filter(([k]) => k !== key));
      const candidate = { ...envelopeOf(input), payload: without };
      expect(validateEvent(contracts, candidate).ok, `${name} without ${key}`).toBe(false);
    }
    expect(validateEvent(contracts, envelopeOf(input, { description: 'x' })).ok, name).toBe(false);
  });

  test('no payload carries free text, an equipment fact, a bucket, an object key, a price or an address', () => {
    const FORBIDDEN =
      /(^|_)(address|zip|postal|name|phone|email|description|summary|text|notes?|manufacturer|model|serial|bucket|object|key|price|amount|cost)(_|$)/i;
    for (const [name, input] of BUILT) {
      const serialized = JSON.stringify(input.payload);
      expect(serialized, name).not.toContain('NEEDLE');
      // FIX-SVC-006 D-9: the technician-confirmed price stays out of every version 1 payload
      expect(serialized, name).not.toContain('7777777');
      expect(serialized, name).not.toMatch(/amount_minor|currency|"USD"/);
      for (const [key, value] of Object.entries(input.payload)) {
        expect(FORBIDDEN.test(key), `${name}.${key}`).toBe(false);
        // every value is an id, an instant, a closed code, a content type, a count, a flag or null
        const scalar = (v: unknown): boolean =>
          v === null ||
          typeof v === 'number' ||
          typeof v === 'boolean' ||
          (typeof v === 'string' &&
            /^([0-9a-f-]{36}|\d{4}-\d\d-\d\dT[\d:.]+Z|[A-Z][A-Z0-9_]*|[a-z]+\/[a-z0-9.+-]+)$/.test(
              v,
            ));
        const ok = Array.isArray(value) ? value.every(scalar) : scalar(value);
        expect(ok, `${name}.${key}`).toBe(true);
      }
    }
    // and no schema property is a free-form string: every string is a format, a pattern or an enum
    for (const event of SERVICE_EVENTS) {
      const schema = contracts.byType.get(event.eventType);
      expect(schema, event.constant).toBeDefined();
    }
    const dir = join(root, 'contracts/events/service-execution');
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.schema.json'))) {
      const schema = JSON.parse(readFileSync(join(dir, file), 'utf8')) as {
        additionalProperties: boolean;
        required: string[];
        properties: Record<
          string,
          {
            type: unknown;
            format?: string;
            pattern?: string;
            enum?: unknown[];
            items?: { format?: string };
          }
        >;
      };
      expect(schema.additionalProperties, file).toBe(false);
      expect(schema.required.sort(), file).toEqual(Object.keys(schema.properties).sort());
      for (const [key, prop] of Object.entries(schema.properties)) {
        const types = Array.isArray(prop.type) ? prop.type : [prop.type];
        if (types.includes('string')) {
          expect(
            prop.format !== undefined || prop.pattern !== undefined || prop.enum !== undefined,
            `${file}.${key}`,
          ).toBe(true);
        }
        if (types.includes('array')) expect(prop.items?.format, `${file}.${key}`).toBe('uuid');
      }
    }
  });

  test('a builder refuses a row that does not show the fact its event announces', () => {
    expect(() => workOrderCreatedEvent(context, workOrder('ACCEPTED'))).toThrow(TypeError);
    expect(() => workCompletedEvent(context, workOrder('IN_PROGRESS'), completion, [])).toThrow(
      TypeError,
    );
    expect(() =>
      workCompletedEvent(
        context,
        workOrder('COMPLETED'),
        { ...completion, workOrderId: id(31) },
        [],
      ),
    ).toThrow(TypeError);
    expect(() => workOrderClosedEvent(context, workOrder('CUSTOMER_REVIEW'))).toThrow(TypeError);
    expect(() => scopeChangeRequestedEvent(context, change('APPROVED'))).toThrow(TypeError);
    expect(() => scopeChangeDecidedEvent(context, change('PENDING'))).toThrow(TypeError);
    expect(() =>
      completionEvidenceAttachedEvent(context, { ...evidence, processingStatus: 'PENDING_UPLOAD' }),
    ).toThrow(TypeError);
    expect(() =>
      scopeConfirmedEvent(context, workOrder('SCOPE_CONFIRMED'), confirmation, {
        ...version,
        id: id(52),
      }),
    ).toThrow(TypeError);
  });

  test('the completion names its assignment, technician, decision and evidence: the facts Fulfillment ends the assignment from (D-10)', () => {
    const [, built] = BUILT.find(([name]) => name === 'WORK_COMPLETED') ?? [];
    expect(built?.event_type).toBe(WORK_COMPLETED.eventType);
    expect(built?.payload).toEqual({
      work_order_id: id(30),
      service_request_id: id(1),
      assignment_id: id(8),
      technician_id: id(7),
      technician_completion_id: id(100),
      policy_decision_id: id(101),
      evidence_ids: [id(90)],
      completed_at: T.toISOString(),
    });
  });

  test('a sign-off says whether a person recorded it for the homeowner', () => {
    expect(customerSignedOffEvent(context, signoff).payload.recorded_for_homeowner).toBe(true);
    expect(
      customerSignedOffEvent(context, { ...signoff, recordedByUserId: null }).payload
        .recorded_for_homeowner,
    ).toBe(false);
  });
});

/**
 * The records the commands write outside the machines: the creation and the child rows, read from
 * the command sources (`childRecord('X', 'y', ...)` and the inline `aggregate: 'X', operation: 'y'`
 * literals), so a new record kind cannot appear without the table deciding its event.
 */
function commandRecords(): string[] {
  const keys = new Set<string>();
  for (const file of readdirSync(here).filter(
    (f) => f.endsWith('-commands.ts') && !f.includes('.test'),
  )) {
    const text = readFileSync(join(here, file), 'utf8');
    for (const m of text.matchAll(/childRecord\(\s*'([A-Za-z]+)',\s*'([A-Za-z]+)'/g)) {
      keys.add(`${m[1] ?? ''}:${m[2] ?? ''}`);
    }
    for (const m of text.matchAll(/aggregate: '([A-Za-z]+)',\s*operation: '([A-Za-z]+)'/g)) {
      keys.add(`${m[1] ?? ''}:${m[2] ?? ''}`);
    }
  }
  return [...keys];
}

describe('FIX-SVC-004 D-2: the table from transition records to events', () => {
  const operations = MACHINES.flatMap((machine) =>
    machine.transitions.map((t) => `${machine.aggregate}:${t.operation}`),
  );
  const all = [...new Set([...operations, ...commandRecords()])];

  test('every operation of every machine, and every record a command writes, is classified', () => {
    expect(commandRecords().length).toBeGreaterThanOrEqual(9);
    for (const key of all) expect(EVENT_OF_RECORD[key], key).toBeDefined();
    // and nothing in the table names a record that cannot be produced
    for (const key of Object.keys(EVENT_OF_RECORD)) expect(all, key).toContain(key);
  });

  test('every event of section 9 is announced by at least one record, and only those', () => {
    const announced = new Set(Object.values(EVENT_OF_RECORD).filter((v) => v !== NO_EVENT));
    expect([...announced].sort()).toEqual(SERVICE_EVENTS.map((e) => e.constant).sort());
  });

  test('the records with no event are exactly the ones section 9 names no event for (plan section 3)', () => {
    expect(
      Object.entries(EVENT_OF_RECORD)
        .filter(([, v]) => v === NO_EVENT)
        .map(([k]) => k)
        .sort(),
    ).toEqual(
      [
        'CompletionEvidence:rejectEvidenceUpload',
        'CompletionEvidence:requestCompletionEvidenceUpload',
        'RejectionPathChoice:recordRejectionPathChoice',
        'ScopeVersion:confirmScope',
        'ScopeVersion:requestScopeChange',
        'WorkOrder:approveScopeChange',
        'WorkOrder:beginTechnicianReview',
        'WorkOrder:cancelAfterRejection',
        'WorkOrder:openCustomerReview',
        'WorkOrder:recordTechnicianArrived',
        'WorkOrder:recordTechnicianEnRoute',
        'WorkOrder:recordVisitScheduled',
        'WorkOrder:rejectScopeChange',
        'WorkOrder:requestScopeChange',
        'WorkOrder:resumeAfterRejection',
        'WorkOrder:resumeApprovedWork',
        'WorkOrder:supersedeWorkOrder',
      ].sort(),
    );
  });

  test('a record the table does not list is a TypeError, never a silent drop', async () => {
    const sink = createOutboxTransitionSink({
      outbox: { append: () => Promise.reject(new Error('not reached')) },
      readers: {} as never,
    });
    await expect(
      sink.record(
        {} as never,
        [
          {
            aggregate: 'WorkOrder',
            operation: 'aBrandNewOperation',
            aggregateId: id(30),
            versionRead: 1,
            from: 'A',
            to: 'B',
          },
        ],
        { operation: 'Fixture', actor: USER },
      ),
    ).rejects.toThrow(TypeError);
  });

  test('a child record without its work order id is a TypeError (D-2)', async () => {
    const sink = createOutboxTransitionSink({
      outbox: { append: () => Promise.reject(new Error('not reached')) },
      readers: { workOrders: { listFindings: () => Promise.resolve([finding]) } } as never,
    });
    await expect(
      sink.record(
        {} as never,
        [
          {
            aggregate: 'TechnicianFinding',
            operation: 'recordTechnicianFinding',
            aggregateId: id(40),
            versionRead: 1,
            from: 'NONE',
            to: 'RECORDED',
          },
        ],
        { operation: 'Fixture', actor: USER },
      ),
    ).rejects.toThrow(/work order id/);
  });
});
