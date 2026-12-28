import { money } from '@fixora/money';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { findRepositoryRoot, loadEventContracts, validateEvent } from '@fixora/platform-events';
import type { OutboxEventInput } from '@fixora/platform-outbox';
import { describe, expect, test } from 'vitest';

import {
  RETIRED_SERVICE_EVENTS,
  SERVICE_EVENTS,
  SERVICE_PRODUCER,
  WORK_COMPLETED,
} from '../../contracts/events.js';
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
import { stripComments } from '../../domain/state-machines/strip-comments.test-support.js';
import { MACHINES, WORK_ORDER_TRANSITIONS } from '../../domain/state-machines/transitions.js';
import { CANCELLATION_CAUSES } from '../../domain/value-objects/vocabulary.js';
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
  workOrderCancelledEvent,
  workOrderClosedEvent,
  workOrderCreatedEvent,
  workStartedEvent,
  workCompletedInEndedVisitEvent,
  workStoppedUnfinishedEvent,
  workTaskCompletedEvent,
} from './service-events.js';

/**
 * FIX-SVC-004 (plan sections 3 and 4, D-1 to D-3; G-COM-004-1 step 1): the eighteen events are registered with strict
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
  workStart: 'NOT_STARTED',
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
/** FIX-SVC-006: a priced version; the lines' amounts must never leave in an event, the total only on the two version 2 payloads. */
const NEEDLE_PRICE = (() => {
  const outcome = scopePrice(
    [
      { kind: 'LABOR', amount: money(7_000_001n, 'USD') },
      { kind: 'MATERIALS', amount: money(777_776n, 'USD') },
    ],
    money(7_777_777n, 'USD'),
  );
  if (!outcome.ok) throw new Error('fixture');
  return outcome.price;
})();
const NEEDLE_TOTAL = { amount_minor: 7_777_777, currency: 'USD' };
/** The payloads allowed to carry the approved price total (W6-C4), and nothing else may. */
const PRICED_EVENTS = ['SCOPE_CONFIRMED', 'SCOPE_CHANGE_APPROVED'];
/** FIX-SVC-008 D-3: `PART_INSTALLED` version 2 carries the equipment and the part's identifiers. */
const IDENTIFIER_EVENTS = ['PART_INSTALLED'];
const IDENTIFIER_FIELDS = ['manufacturer', 'model_number', 'serial_number'];
const VERSION_2_EVENTS = [...PRICED_EVENTS, ...IDENTIFIER_EVENTS];
const version: ScopeVersion = {
  id: id(50),
  workOrderId: id(30),
  versionNumber: 1,
  basedOnScopeVersionId: null,
  workDescription: 'NEEDLE scope text',
  authoredByTechnicianId: id(7),
  createdAt: T,
  // FIX-SVC-006: the confirmed version is priced; only its total may leave, on version 2
  price: NEEDLE_PRICE,
};
/** The version a change proposes (id 51), priced like the confirmed one. */
const proposedVersion = (overrides: Partial<ScopeVersion> = {}): ScopeVersion => ({
  ...version,
  id: id(51),
  versionNumber: 2,
  basedOnScopeVersionId: id(50),
  ...overrides,
});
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
  equipmentId: id(90),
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
  [
    'SCOPE_CHANGE_APPROVED',
    scopeChangeDecidedEvent(context, change('APPROVED'), proposedVersion()),
  ],
  ['SCOPE_CHANGE_REJECTED', scopeChangeDecidedEvent(context, change('REJECTED'))],
  ['WORK_STARTED', workStartedEvent(context, workOrder('IN_PROGRESS'))],
  ['WORK_TASK_COMPLETED', workTaskCompletedEvent(context, task)],
  ['PART_INSTALLED', partInstalledEvent(context, part, workOrder('IN_PROGRESS'))],
  ['COMPLETION_EVIDENCE_ATTACHED', completionEvidenceAttachedEvent(context, evidence)],
  [
    'WORK_COMPLETED',
    workCompletedEvent(context, workOrder('COMPLETED'), completion, [evidence.id]),
  ],
  ['CUSTOMER_SIGNED_OFF', customerSignedOffEvent(context, signoff)],
  ['SERVICE_OUTCOME_RECORDED', serviceOutcomeRecordedEvent(context, outcome)],
  ['WORK_ORDER_CLOSED', workOrderClosedEvent(context, workOrder('CLOSED'))],
  [
    'WORK_ORDER_CANCELLED',
    workOrderCancelledEvent(context, workOrder('CANCELLED'), 'ASSIGNMENT_ENDED'),
  ],
  [
    'WORK_STOPPED_UNFINISHED',
    workStoppedUnfinishedEvent(context, { ...workOrder('IN_PROGRESS'), workStart: 'STARTED' }, T),
  ],
  [
    'WORK_COMPLETED_IN_ENDED_VISIT',
    workCompletedInEndedVisitEvent(context, workOrder('COMPLETED'), T),
  ],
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

/**
 * D-3 and Catalog section 17: the three events naming a homeowner by reference are CONFIDENTIAL;
 * FIX-SVC-006: version 2 of `SCOPE_CONFIRMED` carries a price total and is CONFIDENTIAL too.
 * FIX-SVC-008: version 2 of `PART_INSTALLED` carries serial numbers and is CONFIDENTIAL.
 */
const CONFIDENTIAL = ['SCOPE_CHANGE_APPROVED', 'SCOPE_CHANGE_REJECTED', 'CUSTOMER_SIGNED_OFF'];
const classificationOf = (constant: string, version: number) =>
  CONFIDENTIAL.includes(constant) ||
  (['SCOPE_CONFIRMED', 'PART_INSTALLED'].includes(constant) && version === 2)
    ? 'CONFIDENTIAL'
    : 'INTERNAL';

describe('FIX-SVC-004: the eighteen Service Execution events', () => {
  test('all eighteen are registered, owned by Service Execution, with the class and classification of the plan; two also at version 2 (FIX-SVC-006)', () => {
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
    const key = (e: { constant: string; version: number }) => `${e.constant}@${String(e.version)}`;
    // every published identity and every retired one is registered, and nothing else
    expect(registered.map(key).sort()).toEqual(
      [...SERVICE_EVENTS, ...RETIRED_SERVICE_EVENTS].map(key).sort(),
    );
    expect(registered).toHaveLength(21);
    expect(SERVICE_EVENTS.filter((e) => e.version === 2).map((e) => e.constant)).toEqual(
      VERSION_2_EVENTS,
    );
    for (const event of registered) {
      expect(event.status, event.constant).toBe('registered');
      expect([1, 2], event.constant).toContain(event.version);
      expect(event.retention_class, event.constant).toBe('delivered-outbox-event');
      expect(event.pii_classification, key(event)).toBe(
        classificationOf(event.constant, event.version),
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
      expect(input.event_version, name).toBe(VERSION_2_EVENTS.includes(name) ? 2 : 1);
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

  test('WORK_STOPPED_UNFINISHED is refused unless work had started, was not completed and the assignment ended', () => {
    const build = (state: WorkOrder['state'], workStart: WorkOrder['workStart'], at?: Date) =>
      workStoppedUnfinishedEvent(context, { ...workOrder(state), workStart }, at);
    expect(build('CANCELLED', 'STARTED', T).payload).toEqual({
      work_order_id: id(30),
      service_request_id: id(1),
      assignment_ended_at: T.toISOString(),
    });
    for (const start of ['NOT_STARTED', 'NOT_KNOWN'] as const) {
      expect(() => build('CANCELLED', start, T), start).toThrow(TypeError);
    }
    for (const state of ['COMPLETED', 'CUSTOMER_REVIEW', 'CLOSED'] as const) {
      expect(() => build(state, 'STARTED', T), state).toThrow(TypeError);
    }
    expect(() => build('IN_PROGRESS', 'STARTED')).toThrow(TypeError);
  });

  test('WORK_COMPLETED_IN_ENDED_VISIT is refused unless the work was completed and the assignment ended', () => {
    for (const state of ['COMPLETED', 'CUSTOMER_REVIEW', 'CLOSED'] as const) {
      const built = workCompletedInEndedVisitEvent(context, workOrder(state), T);
      expect(built.payload.assignment_ended_at, state).toBe(T.toISOString());
    }
    for (const state of ['IN_PROGRESS', 'CANCELLED'] as const) {
      const wrong = () => workCompletedInEndedVisitEvent(context, workOrder(state), T);
      expect(wrong, state).toThrow(TypeError);
    }
    const noEnd = () => workCompletedInEndedVisitEvent(context, workOrder('COMPLETED'), undefined);
    expect(noEnd).toThrow(TypeError);
  });

  test('no payload carries free text, an equipment fact, a bucket, an object key, a price or an address', () => {
    const FORBIDDEN =
      /(^|_)(address|zip|postal|name|phone|email|description|summary|text|notes?|manufacturer|model|serial|bucket|object|key|price|amount|cost)(_|$)/i;
    for (const [name, built] of BUILT) {
      // FIX-SVC-008 D-3: the identifiers are on PART_INSTALLED version 2 only, exactly as stored
      const identifiers = IDENTIFIER_EVENTS.includes(name);
      const payload = Object.fromEntries(
        Object.entries(built.payload).filter(
          ([key]) => !identifiers || !IDENTIFIER_FIELDS.includes(key),
        ),
      );
      if (identifiers) {
        expect(
          IDENTIFIER_FIELDS.map((key) => built.payload[key]),
          name,
        ).toEqual([part.manufacturer, part.modelNumber, part.serialNumber]);
      } else {
        for (const key of IDENTIFIER_FIELDS)
          expect(key in built.payload, `${name}.${key}`).toBe(false);
      }
      const input = { ...built, payload };
      const serialized = JSON.stringify(input.payload);
      expect(serialized, name).not.toContain('NEEDLE');
      // FIX-SVC-006 (W6-C4): the price lines never leave; the total only on the two v2 payloads
      expect(serialized, name).not.toContain('7000001');
      expect(serialized, name).not.toContain('777776');
      const { approved_total: total, ...rest } = input.payload as Record<string, unknown>;
      if (PRICED_EVENTS.includes(name)) expect(total, name).toEqual(NEEDLE_TOTAL);
      else expect('approved_total' in input.payload, name).toBe(false);
      expect(JSON.stringify(rest), name).not.toContain('7777777');
      expect(JSON.stringify(rest), name).not.toMatch(/amount_minor|currency|"USD"/);
      for (const [key, value] of Object.entries(rest)) {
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

  // FIX-SVC-006 (founder round 18, correction W6-C4; ADR-0018 M-7, M-8)
  test('version 2 carries the approved total exactly as stored, null for an unpriced version, and the largest amount round-trips', () => {
    const MAX = 9_007_199_254_740_991n;
    const maxPrice = (() => {
      const outcome = scopePrice([{ kind: 'LABOR', amount: money(MAX, 'USD') }], money(MAX, 'USD'));
      if (!outcome.ok) throw new Error('fixture');
      return outcome.price;
    })();
    const cases: readonly (readonly [string, ScopeVersion['price'], unknown])[] = [
      ['unpriced', null, null],
      ['largest', maxPrice, { amount_minor: 9_007_199_254_740_991, currency: 'USD' }],
    ];
    for (const [label, price, expected] of cases) {
      const confirmed = scopeConfirmedEvent(context, workOrder('SCOPE_CONFIRMED'), confirmation, {
        ...version,
        price,
      });
      const approved = scopeChangeDecidedEvent(
        context,
        change('APPROVED'),
        proposedVersion({ price }),
      );
      for (const input of [confirmed, approved]) {
        expect(input.event_version, label).toBe(2);
        expect(input.payload.approved_total, label).toEqual(expected);
        expect(validateEvent(contracts, envelopeOf(input)).ok, label).toBe(true);
        // through JSON and back, exactly (M-8)
        const back = JSON.parse(JSON.stringify(input.payload)) as { approved_total: unknown };
        expect(back.approved_total, label).toEqual(expected);
      }
    }
    // a rejection carries no amount (version 1)
    const rejected = scopeChangeDecidedEvent(context, change('REJECTED'));
    expect(rejected.event_version).toBe(1);
    expect('approved_total' in rejected.payload).toBe(false);
  });

  test('version 2 refuses a non-canonical total: a string, a float, zero, an extra key, a missing currency', () => {
    const [, built] = BUILT.find(([name]) => name === 'SCOPE_CONFIRMED') ?? [];
    if (built === undefined) throw new Error('fixture');
    for (const bad of [
      { amount_minor: '7777777', currency: 'USD' },
      { amount_minor: 77.5, currency: 'USD' },
      { amount_minor: 0, currency: 'USD' },
      { amount_minor: 1, currency: 'usd' },
      { amount_minor: 1 },
      { amount_minor: 1, currency: 'USD', lines: [] },
    ]) {
      expect(
        validateEvent(contracts, envelopeOf(built, { approved_total: bad })).ok,
        JSON.stringify(bad),
      ).toBe(false);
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
    expect(() => workOrderCancelledEvent(context, workOrder('CLOSED'), 'ASSIGNMENT_ENDED')).toThrow(
      TypeError,
    );
    for (const cause of [undefined, 'HOMEOWNER_CANCELLED_MID_VISIT' as never]) {
      expect(() => workOrderCancelledEvent(context, workOrder('CANCELLED'), cause)).toThrow(
        TypeError,
      );
    }
    expect(() => scopeChangeRequestedEvent(context, change('APPROVED'))).toThrow(TypeError);
    expect(() => scopeChangeDecidedEvent(context, change('PENDING'))).toThrow(TypeError);
    // FIX-SVC-006: an approval names the version it approves; another one, or none, is refused
    expect(() => scopeChangeDecidedEvent(context, change('APPROVED'))).toThrow(TypeError);
    expect(() =>
      scopeChangeDecidedEvent(context, change('APPROVED'), proposedVersion({ id: id(52) })),
    ).toThrow(TypeError);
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

  test.each([...CANCELLATION_CAUSES])(
    'WORK_ORDER_CANCELLED carries exactly the five fields, cause %s; another cause or state is refused',
    (cause) => {
      const built = workOrderCancelledEvent(context, workOrder('CANCELLED'), cause);
      expect(built).toMatchObject({
        event_type: 'fixora.service_execution.work_order_cancelled',
        event_version: 1,
        aggregate_type: 'WorkOrder',
        aggregate_id: id(30),
        occurred_at: T,
      });
      expect(built.payload).toEqual({
        work_order_id: id(30),
        service_request_id: id(1),
        state: 'CANCELLED',
        cause,
        cancelled_at: T.toISOString(),
      });
      expect(validateEvent(contracts, envelopeOf(built)).ok).toBe(true);
      for (const bad of [{ cause: 'OTHER' }, { cause: null }, { state: 'CLOSED' }]) {
        expect(validateEvent(contracts, envelopeOf(built, bad)).ok, JSON.stringify(bad)).toBe(
          false,
        );
      }
    },
  );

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
        'WorkOrder:openCustomerReview',
        'WorkOrder:recordTechnicianArrived',
        'WorkOrder:recordTechnicianEnRoute',
        'WorkOrder:recordVisitScheduled',
        'WorkOrder:rejectScopeChange',
        'WorkOrder:requestScopeChange',
        'WorkOrder:resumeAfterRejection',
        'WorkOrder:resumeApprovedWork',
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

  // G-COM-004-1 step 1: no path into CANCELLED may be silent
  const cancelling = WORK_ORDER_TRANSITIONS.filter((t) => t.to === 'CANCELLED');
  const sinkOver = (state: WorkOrder['state'], appended: OutboxEventInput[]) =>
    createOutboxTransitionSink({
      outbox: {
        append: (_tx: unknown, event: OutboxEventInput) => {
          appended.push(event);
          return Promise.resolve();
        },
      } as never,
      readers: {
        workOrders: { loadWorkOrder: () => Promise.resolve(workOrder(state)) },
      } as never,
    });
  const cancelledRecord = (operation: string, from: string) => ({
    aggregate: 'WorkOrder',
    operation,
    aggregateId: id(30),
    versionRead: 3,
    from,
    to: 'CANCELLED',
  });
  const fixture = { operation: 'Fixture', actor: USER };

  test('every row of the state table into CANCELLED announces WORK_ORDER_CANCELLED, with the cause of the record', async () => {
    expect(cancelling.length).toBeGreaterThanOrEqual(11);
    for (const { operation, from } of cancelling) {
      expect(EVENT_OF_RECORD[`WorkOrder:${operation}`], operation).toBe('WORK_ORDER_CANCELLED');
      for (const cause of CANCELLATION_CAUSES) {
        const appended: OutboxEventInput[] = [];
        await sinkOver('CANCELLED', appended).record(
          {} as never,
          [{ ...cancelledRecord(operation, from), cancellationCause: cause }],
          fixture,
        );
        expect(
          appended.map((e) => [e.event_type, e.payload.cause]),
          `${from} ${operation}`,
        ).toEqual([['fixora.service_execution.work_order_cancelled', cause]]);
      }
    }
  });

  test('a record into CANCELLED fails closed when its operation announces nothing, or when it states no cause', async () => {
    const appended: OutboxEventInput[] = [];
    const sink = sinkOver('CANCELLED', appended);
    await expect(
      sink.record({} as never, [cancelledRecord('resumeAfterRejection', 'CREATED')], fixture),
    ).rejects.toThrow(/enters CANCELLED and announces NO_EVENT/);
    await expect(
      sink.record({} as never, [cancelledRecord('supersedeWorkOrder', 'CREATED')], fixture),
    ).rejects.toThrow(/no known cause/);
    expect(appended).toEqual([]);
  });

  test('the commands that call a cancelling rule are exactly the ones work-order-cancelled.integration.test.ts drives', () => {
    // a rule that enters CANCELLED states a cause through `cancelling(`; a new caller, or a new
    // rule, changes this list and owes a case in that suite
    const rules = stripComments(
      readFileSync(join(here, '../../domain/state-machines/work-order-operations.ts'), 'utf8'),
    );
    expect(rules.match(/\bcancelling\(/g)).toHaveLength(1 + 4);
    const RULES =
      /\b(cancelAfterRejection|supersedeWorkOrder|cancelAfterAssignmentEnded|closeAfterAssignmentEnded)\(/g;
    const callers = readdirSync(here)
      .filter((f) => f.endsWith('.ts') && !f.includes('.test'))
      .flatMap((f) =>
        [...stripComments(readFileSync(join(here, f), 'utf8')).matchAll(RULES)].map(
          (m) => `${f}:${m[1] ?? ''}`,
        ),
      );
    expect(callers.sort()).toEqual([
      'ended-assignment-close.ts:closeAfterAssignmentEnded',
      'staff-commands.ts:cancelAfterRejection',
      'staff-commands.ts:supersedeWorkOrder',
    ]);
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
