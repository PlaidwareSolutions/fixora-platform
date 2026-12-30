import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { AppError, defineError } from '@fixora/platform-errors';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { LIST_LIMIT, type ServiceApplication } from '../../contracts/application.js';
import { useTestDatabase } from '../../infrastructure/repositories/service.test-support.js';
import { completionEvidenceRepository } from '../../infrastructure/repositories/completion-evidence-repository.js';
import {
  CONDITIONS,
  OUTCOME_CODES,
  type Party,
  type TestStore,
  type World,
  composeFor,
  endAssignment,
  newWorld,
  op,
  seedAssignment,
  user,
  TEST_PRICE,
} from './application.test-support.js';
import {
  type Readers,
  type Stage,
  type Staged,
  codeOf,
  fingerprint,
  inTxOf,
  stagesOf,
} from './proving.test-support.js';

/**
 * FIX-SVC-005 plan D-8, D-9, D-10 (requirement step 4; acceptance criterion 4): every dependency
 * of the commands (the Fulfillment assignment and request facts, the Supply technician rows, the
 * object store and the limits, the governed outcome list; the policy port has its own suite) in each
 * failure shape (it rejects, it answers nothing, it answers a fact that no longer matches the work
 * order) on each command that reads it: the stable code of the table and NOTHING written, never a
 * pass (ADR-0011 S6). Then the retry battery over the REAL outbox (a replayed operation changes
 * nothing and appends no second event; an operation id reused for another command is refused), and
 * the list that makes a pending scope change reach a person (OD-W5-06 option A; FIX-SVC-004 H-7).
 */
const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
if (root === undefined) throw new Error('no repository root');
const outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) });

const T = 'SERVICE_ACTOR_NOT_PERMITTED';
const PORT = 'SERVICE_PORT_UNAVAILABLE';

/** A memory store whose provider calls can be made to fail (a provider outage). */
type StoreFault = false | 'provider' | 'other';

/**
 * The provider failure the real R2 store throws (`providerFailure(PROVIDER_UNAVAILABLE, ...)` of
 * `@fixora/platform-adapters`, `platform/storage/src/r2.ts`), rebuilt here with the same definition
 * (the package is not a dependency of this domain): code, status 503, retryable, PROVIDER category.
 */
const PROVIDER_UNAVAILABLE = defineError({
  code: 'PROVIDER_UNAVAILABLE',
  category: 'PROVIDER',
  status: 503,
  retryable: true,
  message: 'The external provider is temporarily unavailable.',
  owner: 'FIX-PLAT-008',
});
const fault = (kind: StoreFault): Error =>
  kind === 'provider' ? new AppError(PROVIDER_UNAVAILABLE) : new Error('provider down');

function faultyStore(): TestStore & { failSign: StoreFault; failInspect: StoreFault } {
  const inner = createMemoryObjectStore({ ttlSeconds: 900 });
  const store = {
    failSign: false as StoreFault,
    failInspect: false as StoreFault,
    get bucket() {
      return inner.bucket;
    },
    signUpload: (input: Parameters<TestStore['signUpload']>[0]) => {
      if (store.failSign !== false) throw fault(store.failSign);
      return inner.signUpload(input);
    },
    signRead: (input: Parameters<TestStore['signRead']>[0]) => inner.signRead(input),
    inspect: (key: string, context: Parameters<TestStore['inspect']>[1]) =>
      store.failInspect !== false
        ? Promise.reject(fault(store.failInspect))
        : inner.inspect(key, context),
    delete: (key: string, context: Parameters<TestStore['delete']>[1]) =>
      inner.delete(key, context),
    put: (key: string, object: { contentType: string; sizeBytes: number }) => {
      inner.put(key, object);
    },
    remove: (key: string) => {
      inner.remove(key);
    },
    issued: () => inner.issued(),
  };
  return store;
}

describe('FIX-SVC-005: failure shapes, the retry battery and the pending list', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = inTxOf(db);
  const STAFF = op();
  const readers: Readers = {
    audit: (actorId) => readAuditEvents(db(), { actorId }),
    outbox: (aggregateId) => readOutboxEvents(db(), { aggregateId }),
  };
  let world: World;
  let store: ReturnType<typeof faultyStore>;
  let app: ServiceApplication;
  const fresh = (options: { readonly store?: boolean; readonly limits?: boolean } = {}) => {
    store = faultyStore();
    world = newWorld(store);
    world.outcomeCodes = OUTCOME_CODES;
    app = composeFor(db(), world, { ...options, outbox });
  };
  const { stage, tech, techInput } = stagesOf({
    app: () => app,
    world: () => world,
    inTx,
    staffUserId: STAFF,
  });
  const print = (s: Staged) =>
    fingerprint(db, readers, s.workOrderId, [
      STAFF,
      s.party.technicianUserId,
      s.party.homeownerUserId,
    ]);
  const homeowner = (s: Staged) => ({
    actor: user(s.party.homeownerUserId),
    operationId: op(),
    workOrderId: s.workOrderId,
    scopeChangeId: s.change?.id,
    expectedChangeVersion: s.change?.version,
    proposedScopeVersionId: s.change?.proposed_scope_version_id,
  });
  const person = (s: Staged, extra: Record<string, unknown> = {}) => ({
    actor: user(STAFF),
    operationId: op(),
    workOrderId: s.workOrderId,
    ...extra,
  });

  type Run = (s: Staged) => Promise<unknown>;
  const RUNS: Record<string, { readonly stage: Stage; readonly run: Run }> = {
    accept: {
      stage: 'CREATED',
      run: (s) => inTx((tx) => app.commands.acceptWorkOrder(tx, tech(s.party, s.workOrderId))),
    },
    start: {
      stage: 'ARRIVED',
      run: (s) => inTx((tx) => app.commands.startWork(tx, tech(s.party, s.workOrderId))),
    },
    approve: {
      stage: 'SCOPE_CHANGE_PENDING',
      run: (s) => inTx((tx) => app.commands.approveScopeChange(tx, homeowner(s))),
    },
    reject: {
      stage: 'SCOPE_CHANGE_PENDING',
      run: (s) => inTx((tx) => app.commands.rejectScopeChange(tx, homeowner(s))),
    },
    confirmResume: {
      stage: 'REJECTED_WITH_CHOICE',
      run: (s) => inTx((tx) => app.commands.confirmRejectionPath(tx, person(s))),
    },
    signoff: {
      stage: 'COMPLETED',
      run: (s) =>
        inTx((tx) =>
          app.commands.recordCustomerSignoff(
            tx,
            person(s, {
              instructionReference: 'Homeowner asked us by phone.',
              instructionReceivedAt: new Date(),
            }) as never,
          ),
        ),
    },
    outcome: {
      stage: 'COMPLETED',
      run: (s) =>
        inTx((tx) =>
          app.commands.recordServiceOutcome(
            tx,
            person(s, { outcomeCode: 'TEST_RESOLVED' }) as never,
          ),
        ),
    },
    evidenceRequest: {
      stage: 'IN_PROGRESS',
      run: (s) =>
        inTx((tx) =>
          app.commands.requestCompletionEvidenceUpload(
            tx,
            tech(s.party, s.workOrderId, {
              evidenceKind: 'AFTER',
              contentType: 'image/jpeg',
              sizeBytes: 10,
            }),
          ),
        ),
    },
    attach: {
      stage: 'EVIDENCE_REQUESTED',
      run: (s) =>
        inTx((tx) =>
          app.commands.attachCompletionEvidence(
            tx,
            tech(s.party, s.workOrderId, { evidenceId: s.evidenceId }),
          ),
        ),
    },
  };

  /** The other technician of a fact that no longer matches the work order. */
  const reassignedFact = (p: Party) => {
    const fact = world.assignments.get(p.assignmentId);
    if (fact === undefined) throw new Error('seed');
    world.assignments.set(p.assignmentId, { ...fact, technicianId: randomUUID() });
  };

  type Arrange = (p: Party) => void;
  const SHAPES: Record<string, Arrange> = {
    'Fulfillment rejects': () => {
      world.failFulfillment = true;
    },
    'Fulfillment has no such assignment': (p) => {
      world.assignments.delete(p.assignmentId);
    },
    'the assignment names another technician': reassignedFact,
    'the assignment has ended': (p) => {
      endAssignment(world, p.assignmentId, new Date(), 'REQUEST_CANCELLED');
    },
    'Fulfillment has no such request': (p) => {
      world.requests.delete(p.requestId);
    },
    'Supply rejects': () => {
      world.failTechnicians = true;
    },
    'Supply answers no row for the user': (p) => {
      world.technicians.delete(p.technicianUserId);
    },
    'the store cannot sign (a provider failure)': () => {
      store.failSign = 'provider';
    },
    'the store cannot sign (any other failure)': () => {
      store.failSign = 'other';
    },
    'the store cannot be inspected (any other failure)': () => {
      store.failInspect = 'other';
    },
    'the store cannot be inspected (a provider failure)': () => {
      store.failInspect = 'provider';
    },
    'the outcome list is not set (OD-SVC-002-02)': () => {
      world.outcomeCodes = null;
    },
  };

  /** [shape, command, the stable code]: each shape on each command that reads that dependency. */
  const TABLE: readonly [string, keyof typeof RUNS, string][] = [
    ['Fulfillment rejects', 'accept', PORT],
    ['Fulfillment rejects', 'start', PORT],
    ['Fulfillment rejects', 'approve', PORT],
    ['Fulfillment rejects', 'reject', PORT],
    ['Fulfillment rejects', 'confirmResume', PORT],
    ['Fulfillment rejects', 'signoff', PORT],
    ['Fulfillment rejects', 'evidenceRequest', PORT],
    ['Fulfillment has no such assignment', 'accept', T],
    ['Fulfillment has no such assignment', 'approve', T],
    ['Fulfillment has no such assignment', 'confirmResume', T],
    ['the assignment names another technician', 'start', T],
    ['the assignment names another technician', 'approve', T],
    ['the assignment names another technician', 'attach', T],
    ['the assignment has ended', 'start', T],
    ['the assignment has ended', 'reject', T],
    ['the assignment has ended', 'confirmResume', T],
    ['Fulfillment has no such request', 'approve', T],
    // G-W5-09-1: whoever asked for the job is not known, so nobody can be shown to be independent
    ['Fulfillment has no such request', 'signoff', T],
    ['Supply rejects', 'accept', PORT],
    ['Supply rejects', 'approve', PORT],
    ['Supply rejects', 'confirmResume', PORT],
    ['Supply rejects', 'signoff', PORT],
    ['Supply answers no row for the user', 'accept', T],
    ['Supply answers no row for the user', 'evidenceRequest', T],
    // review m1: every store failure is the typed retryable 503, never a 500 and never verified
    [
      'the store cannot sign (a provider failure)',
      'evidenceRequest',
      'SERVICE_STORAGE_UNAVAILABLE',
    ],
    ['the store cannot sign (any other failure)', 'evidenceRequest', 'SERVICE_STORAGE_UNAVAILABLE'],
    ['the store cannot be inspected (a provider failure)', 'attach', 'SERVICE_STORAGE_UNAVAILABLE'],
    ['the store cannot be inspected (any other failure)', 'attach', 'SERVICE_STORAGE_UNAVAILABLE'],
    [
      'the outcome list is not set (OD-SVC-002-02)',
      'outcome',
      'SERVICE_OUTCOME_CODES_UNCONFIGURED',
    ],
  ];

  for (const [shape, command, code] of TABLE) {
    test(`${shape} -> ${command}: ${code}, nothing written`, async () => {
      fresh();
      const p = seedAssignment(world, { appointmentState: 'ARRIVED' });
      const runner = RUNS[command];
      if (runner === undefined) throw new Error(command);
      const s = await stage(p, runner.stage);
      const before = await print(s);
      SHAPES[shape]?.(p);
      const got = await codeOf(runner.run(s));
      world.failFulfillment = false;
      world.failTechnicians = false;
      expect(got).toBe(code);
      expect(await print(s)).toBe(before);
    });
  }

  test('evidence configuration: no store, no limits, an object missing or different: each refused with its code, nothing attached', async () => {
    fresh({ store: false });
    const p = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const s = await stage(p, 'IN_PROGRESS');
    expect(await codeOf(RUNS.evidenceRequest?.run(s) ?? Promise.resolve())).toBe(
      'SERVICE_STORAGE_UNAVAILABLE',
    );
    fresh({ limits: false });
    const q = await stage(seedAssignment(world, { appointmentState: 'ARRIVED' }), 'IN_PROGRESS');
    expect(await codeOf(RUNS.evidenceRequest?.run(q) ?? Promise.resolve())).toBe(
      'SERVICE_EVIDENCE_LIMITS_NOT_SET',
    );
    fresh();
    const r = await stage(
      seedAssignment(world, { appointmentState: 'ARRIVED' }),
      'EVIDENCE_REQUESTED',
    );
    const key = `work-orders/${r.workOrderId}/after/${String(r.evidenceId)}`;
    store.remove(key);
    expect(await codeOf(RUNS.attach?.run(r) ?? Promise.resolve())).toBe(
      'SERVICE_EVIDENCE_NOT_UPLOADED',
    );
    store.put(key, { contentType: 'image/png', sizeBytes: 11 });
    expect(await codeOf(RUNS.attach?.run(r) ?? Promise.resolve())).toBe(
      'SERVICE_EVIDENCE_MISMATCH',
    );
    const stored = await inTx((tx) =>
      completionEvidenceRepository.loadEvidence(tx, String(r.evidenceId)),
    );
    expect(stored?.processingStatus).toBe('PENDING_UPLOAD');
  });

  describe('D-9: the retry battery over the real outbox', () => {
    /** [command, stage, input]: the operation id is replayed exactly. */
    const REPLAYS: readonly [
      keyof ServiceApplication['commands'],
      Stage,
      (s: Staged, id: string) => Record<string, unknown>,
    ][] = [
      [
        'acceptWorkOrder',
        'CREATED',
        (s, id) => ({ ...techInput(s.party, s.workOrderId), operationId: id }),
      ],
      [
        'recordTechnicianFinding',
        'TECH_REVIEW',
        (s, id) => ({
          ...techInput(s.party, s.workOrderId, {
            description: 'A finding.',
            observedAt: new Date(),
          }),
          operationId: id,
        }),
      ],
      [
        'confirmScope',
        'TECH_REVIEW',
        (s, id) => ({
          ...techInput(s.party, s.workOrderId, { workDescription: 'Clear it.', price: TEST_PRICE }),
          operationId: id,
        }),
      ],
      [
        'startWork',
        'ARRIVED',
        (s, id) => ({ ...techInput(s.party, s.workOrderId), operationId: id }),
      ],
      [
        'requestScopeChange',
        'IN_PROGRESS',
        (s, id) => ({
          ...techInput(s.party, s.workOrderId, { workDescription: 'And more.', price: TEST_PRICE }),
          operationId: id,
        }),
      ],
      [
        'recordWorkTask',
        'IN_PROGRESS',
        (s, id) => ({
          ...techInput(s.party, s.workOrderId, {
            scopeVersionId: s.scopeVersionId,
            description: 'Done.',
            completedAt: new Date(),
          }),
          operationId: id,
        }),
      ],
      [
        'recordInstalledPart',
        'IN_PROGRESS',
        (s, id) => ({
          ...techInput(s.party, s.workOrderId, {
            description: 'A part.',
            quantity: 1,
            installedAt: new Date(),
          }),
          operationId: id,
        }),
      ],
      [
        'attachCompletionEvidence',
        'EVIDENCE_REQUESTED',
        (s, id) => ({
          ...techInput(s.party, s.workOrderId, { evidenceId: s.evidenceId }),
          operationId: id,
        }),
      ],
      [
        'approveScopeChange',
        'SCOPE_CHANGE_PENDING',
        (s, id) => ({ ...homeowner(s), operationId: id }),
      ],
      [
        'rejectScopeChange',
        'SCOPE_CHANGE_PENDING',
        (s, id) => ({ ...homeowner(s), operationId: id }),
      ],
      [
        'recordRejectionPathChoice',
        'CUSTOMER_REJECTED',
        (s, id) => ({
          ...techInput(s.party, s.workOrderId, { choice: 'RESUME' }),
          operationId: id,
        }),
      ],
      [
        'confirmRejectionPath',
        'REJECTED_WITH_CHOICE',
        (s, id) => ({ ...person(s), operationId: id }),
      ],
      [
        'recordCustomerSignoff',
        'COMPLETED',
        (s, id) => ({
          ...person(s, { instructionReference: 'By phone.', instructionReceivedAt: new Date() }),
          operationId: id,
        }),
      ],
      [
        'recordServiceOutcome',
        'COMPLETED',
        (s, id) => ({ ...person(s, { outcomeCode: 'TEST_RESOLVED' }), operationId: id }),
      ],
    ];

    for (const [command, target, input] of REPLAYS) {
      test(`${command}: the same operation replayed changes nothing and appends no second event or audit row`, async () => {
        fresh();
        const s = await stage(seedAssignment(world, { appointmentState: 'ARRIVED' }), target);
        const id = randomUUID();
        const fn = app.commands[command] as (
          tx: never,
          input: unknown,
        ) => Promise<{ outcome: string }>;
        const first = await inTx((tx) => fn(tx as never, input(s, id)));
        expect(first.outcome).not.toBe('unchanged');
        const after = await print(s);
        const again = await inTx((tx) => fn(tx as never, input(s, id)));
        expect(again.outcome).toBe('unchanged');
        expect(await print(s)).toBe(after);
      });
    }

    test('review m3: completeWork, closeWorkOrder and requestCompletionEvidenceUpload replayed change nothing; the upload request and the attach are held by the evidence row, not by an operation key', async () => {
      fresh();
      world.policyValues = CONDITIONS;
      const s = await stage(seedAssignment(world, { appointmentState: 'ARRIVED' }), 'IN_PROGRESS');
      // the upload request: the operation id IS the evidence id (FIX-SVC-002 D-6), a replay returns it
      const evidenceId = randomUUID();
      const ask = () =>
        inTx((tx) =>
          app.commands.requestCompletionEvidenceUpload(tx, {
            ...techInput(s.party, s.workOrderId, {
              evidenceKind: 'AFTER',
              contentType: 'image/jpeg',
              sizeBytes: 10,
            }),
            operationId: evidenceId,
          } as never),
        );
      expect((await ask()).outcome).toBe('created');
      let after = await print(s);
      expect((await ask()).outcome).toBe('unchanged');
      expect(await print(s)).toBe(after);
      store.put(`work-orders/${s.workOrderId}/after/${evidenceId}`, {
        contentType: 'image/jpeg',
        sizeBytes: 10,
      });
      await inTx((tx) =>
        app.commands.attachCompletionEvidence(
          tx,
          techInput(s.party, s.workOrderId, { evidenceId }) as never,
        ),
      );
      // completeWork under one operation id, twice: one completion, one event, one audit row
      const completion = randomUUID();
      const complete = () =>
        inTx((tx) =>
          app.commands.completeWork(tx, {
            ...techInput(s.party, s.workOrderId),
            operationId: completion,
          } as never),
        );
      expect((await complete()).outcome).toBe('changed');
      after = await print(s);
      expect((await complete()).outcome).toBe('unchanged');
      expect(await print(s)).toBe(after);
      // the sign-off, then closeWorkOrder under one operation id, twice
      await inTx((tx) =>
        app.commands.recordCustomerSignoff(
          tx,
          person(s, {
            instructionReference: 'By phone.',
            instructionReceivedAt: new Date(),
          }) as never,
        ),
      );
      const closing = randomUUID();
      const close = () =>
        inTx((tx) => app.commands.closeWorkOrder(tx, { ...person(s), operationId: closing }));
      expect((await close()).outcome).toBe('changed');
      after = await print(s);
      expect((await close()).outcome).toBe('unchanged');
      expect(await print(s)).toBe(after);
    });

    test('createWorkOrder: a second creation for the same assignment returns the same work order and writes nothing', async () => {
      fresh();
      const p = seedAssignment(world, { appointmentState: 'ARRIVED' });
      const create = () =>
        inTx((tx) =>
          app.commands.createWorkOrder(tx, {
            actor: user(STAFF),
            operationId: op(),
            assignmentId: p.assignmentId,
          }),
        );
      const first = await create();
      const before = await print({ party: p, workOrderId: first.aggregateId });
      const again = await create();
      expect([again.outcome, again.aggregateId]).toEqual(['unchanged', first.aggregateId]);
      expect(await print({ party: p, workOrderId: first.aggregateId })).toBe(before);
    });

    test('an operation id reused for ANOTHER command of the same work order is SERVICE_IDEMPOTENCY_MISMATCH and writes nothing', async () => {
      fresh();
      const s = await stage(seedAssignment(world, { appointmentState: 'ARRIVED' }), 'IN_PROGRESS');
      const id = randomUUID();
      await inTx((tx) =>
        app.commands.recordWorkTask(tx, {
          ...techInput(s.party, s.workOrderId, {
            scopeVersionId: s.scopeVersionId,
            description: 'Done.',
            completedAt: new Date(),
          }),
          operationId: id,
        } as never),
      );
      const before = await print(s);
      expect(
        await codeOf(
          inTx((tx) =>
            app.commands.recordInstalledPart(tx, {
              ...techInput(s.party, s.workOrderId, {
                description: 'A part.',
                quantity: 1,
                installedAt: new Date(),
              }),
              operationId: id,
            } as never),
          ),
        ),
      ).toBe('SERVICE_IDEMPOTENCY_MISMATCH');
      expect(await print(s)).toBe(before);
    });
  });

  describe('D-10: a pending scope change surfaces to a person (OD-W5-06 option A; FIX-SVC-004 H-7)', () => {
    test('every pending change is listed oldest first with its work order and no work text; a decided one leaves the list; a frozen one stays for the person', async () => {
      fresh();
      const a = await stage(
        seedAssignment(world, { appointmentState: 'ARRIVED' }),
        'SCOPE_CHANGE_PENDING',
      );
      const b = await stage(
        seedAssignment(world, { appointmentState: 'ARRIVED' }),
        'SCOPE_CHANGE_PENDING',
      );
      const c = await stage(
        seedAssignment(world, { appointmentState: 'ARRIVED' }),
        'SCOPE_CHANGE_PENDING',
      );
      /** Every page, through the keyset cursor (review m4). */
      const listed = async () => {
        const rows = [];
        let after: string | undefined;
        for (;;) {
          const page = await app.queries.listPendingScopeChanges(after);
          rows.push(...page.pending);
          if (page.next_after === null) return rows;
          after = page.next_after;
        }
      };
      const mine = (rows: Awaited<ReturnType<typeof listed>>) =>
        rows.filter((r) => [a, b, c].some((x) => x.workOrderId === r.work_order.id));
      const first = mine(await listed());
      expect(first.map((r) => r.work_order.id)).toEqual([
        a.workOrderId,
        b.workOrderId,
        c.workOrderId,
      ]);
      for (const row of first) {
        expect(row.work_order.state).toBe('SCOPE_CHANGE_PENDING');
        expect(row.scope_change.status).toBe('PENDING');
        expect(row.liveness).toBe('AWAITING_HOMEOWNER');
        expect(Object.keys(row).sort()).toEqual(['liveness', 'scope_change', 'work_order']);
      }
      expect(JSON.stringify(first)).not.toMatch(/Clear the drain|replace the trap/);
      // the homeowner decides b: it leaves the list; a's assignment ends: frozen, still listed
      await inTx((tx) => app.commands.approveScopeChange(tx, homeowner(b)));
      endAssignment(world, a.party.assignmentId, new Date(), 'STAFF_TAKEOVER');
      expect(mine(await listed()).map((r) => [r.work_order.id, r.liveness])).toEqual([
        [a.workOrderId, 'FROZEN_ASSIGNMENT_ENDED'],
        [c.workOrderId, 'AWAITING_HOMEOWNER'],
      ]);
      // a fact that cannot be read now is UNKNOWN, never a guess; the list itself still answers
      world.failFulfillment = true;
      try {
        expect(mine(await listed()).map((r) => r.liveness)).toEqual(['UNKNOWN', 'UNKNOWN']);
      } finally {
        world.failFulfillment = false;
      }
    });

    test('review m4: a creator who is the technician (OD-SVC-005-01) is listed as FROZEN_CREATOR_IS_TECHNICIAN', async () => {
      fresh();
      const shared = randomUUID();
      const s = await stage(
        seedAssignment(world, {
          appointmentState: 'ARRIVED',
          technicianUserId: shared,
          homeownerUserId: shared,
        }),
        'SCOPE_CHANGE_PENDING',
      );
      let after: string | undefined;
      let found;
      for (;;) {
        const page = await app.queries.listPendingScopeChanges(after);
        found ??= page.pending.find((r) => r.work_order.id === s.workOrderId);
        if (page.next_after === null) break;
        after = page.next_after;
      }
      expect(found?.liveness).toBe('FROZEN_CREATOR_IS_TECHNICIAN');
    });

    test(`review m4: pages of at most ${String(LIST_LIMIT)}, oldest first, with a keyset cursor that reaches every pending change; an unknown or malformed cursor is refused or empty`, async () => {
      fresh();
      let total = 0;
      for (let after: string | undefined, more = true; more;) {
        const page = await app.queries.listPendingScopeChanges(after);
        total += page.pending.length;
        more = page.next_after !== null;
        after = page.next_after ?? undefined;
      }
      while (total <= LIST_LIMIT) {
        await stage(seedAssignment(world, { appointmentState: 'ARRIVED' }), 'SCOPE_CHANGE_PENDING');
        total += 1;
      }
      const first = await app.queries.listPendingScopeChanges();
      expect(first.pending).toHaveLength(LIST_LIMIT);
      expect(first.next_after).toBe(first.pending.at(-1)?.scope_change.id);
      const second = await app.queries.listPendingScopeChanges(first.next_after ?? undefined);
      const seen = [...first.pending, ...second.pending].map((r) => r.scope_change.id);
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen.length).toBeGreaterThanOrEqual(LIST_LIMIT + 1);
      const times = [...first.pending, ...second.pending].map((r) => r.scope_change.requested_at);
      expect([...times].sort()).toEqual(times);
      expect((await app.queries.listPendingScopeChanges(randomUUID())).pending).toEqual([]);
      expect(await codeOf(app.queries.listPendingScopeChanges('not-a-uuid'))).toBe(
        'SERVICE_REQUEST_INVALID',
      );
    }, 180_000);
  });
});
