import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { systemActorId } from '@fixora/platform-events';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { ServiceApplication, WorkOrderViewer } from '../../contracts/application.js';
import { useTestDatabase } from '../../infrastructure/repositories/service.test-support.js';
import {
  CONDITIONS,
  OUTCOME_CODES,
  type Party,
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
 * FIX-SVC-005 (plan D-2, D-3, D-4, D-11; section 3): every command and query of the application
 * against every command-level actor kind, on real PostgreSQL with the composed application and
 * in-memory ports. A command authorises no permission (the route did, ADR-0011 S5): it re-checks who
 * the actor is against the work order (FIX-SVC-002 D-13, D-18, D-23), so a technician command admits
 * only the work order's own ACTIVE technician with a live assignment, a homeowner decision only the
 * request's creator, a person's command any user but the work order's own technician (F-1) and no
 * system actor; the creation admits a user or exactly its registered consumer (FIX-SVC-004 D-6).
 * Every denied cell must leave the work order's fingerprint unchanged. The inventory test holds the
 * rows equal to the application's own command and query lists, so a new command without a row fails.
 */
type Kind =
  | 'assignee'
  | 'colleague'
  | 'otherTech'
  | 'suspendedAssignee'
  | 'creator'
  | 'otherUser'
  | 'staff'
  | 'consumer'
  | 'unregisteredSystem';

const KINDS: readonly Kind[] = [
  'assignee',
  'colleague',
  'otherTech',
  'suspendedAssignee',
  'creator',
  'otherUser',
  'staff',
  'consumer',
  'unregisteredSystem',
];

/** The user kinds with no tie to the job: whom the staff commands admit. */
const INDEPENDENT: readonly Kind[] = ['otherTech', 'otherUser', 'staff'];

interface Row {
  readonly command: keyof ServiceApplication['commands'];
  readonly stage: Stage | 'ASSIGNMENT';
  readonly input: (s: Staged) => Record<string, unknown> | Promise<Record<string, unknown>>;
  /** The kinds the command admits and what each admitted call answers ('OK' or a stable code). */
  readonly allow: Readonly<Partial<Record<Kind, string>>>;
  /** The answer of every other kind; `SERVICE_ACTOR_NOT_PERMITTED` unless named. */
  readonly deny?: Readonly<Partial<Record<Kind, string>>>;
}

const T = 'SERVICE_ACTOR_NOT_PERMITTED';
/** Marketplace Supply's technician statuses (its vocabulary; another domain's module is not imported). */
const SUPPLY_STATUSES = [
  'INVITED',
  'PROFILE_STARTED',
  'IDENTITY_PENDING',
  'DOCUMENTS_PENDING',
  'PAYMENT_PENDING',
  'TRAINING_PENDING',
  'SANDBOX_TEST',
  'REVIEW',
  'APPROVED',
  'ACTIVE',
  'REJECTED',
  'SUSPENDED',
  'INACTIVE',
] as const;

describe('FIX-SVC-005: the command-level authorization matrix (21 commands, 10 queries + 1, 9 actor kinds)', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = inTxOf(db);
  let world: World;
  let app: ServiceApplication;
  const STAFF = op();
  const OTHER_USER = op();
  const colleagueUser = op();
  const otherTechUser = op();
  const readers: Readers = {
    audit: (actorId) => readAuditEvents(db(), { actorId }),
    outbox: (aggregateId) => readOutboxEvents(db(), { aggregateId }),
  };
  const fresh = () => {
    world = newWorld(createMemoryObjectStore({ ttlSeconds: 900 }));
    world.outcomeCodes = null;
    app = composeFor(db(), world);
  };
  const { stage, tech } = stagesOf({
    app: () => app,
    world: () => world,
    inTx,
    staffUserId: STAFF,
  });

  /** An ARRIVED assignment with a colleague (same company, own row) and another company's technician. */
  function party(): Party {
    const p = seedAssignment(world, { appointmentState: 'ARRIVED' });
    world.technicians.set(colleagueUser, [
      { technicianId: randomUUID(), contractorId: p.contractorId, status: 'ACTIVE' },
    ]);
    world.technicians.set(otherTechUser, [
      { technicianId: randomUUID(), contractorId: randomUUID(), status: 'ACTIVE' },
    ]);
    return p;
  }

  const actorOf = (kind: Kind, p: Party): unknown => {
    switch (kind) {
      case 'assignee':
      case 'suspendedAssignee':
        return user(p.technicianUserId);
      case 'colleague':
        return user(colleagueUser);
      case 'otherTech':
        return user(otherTechUser);
      case 'creator':
        return user(p.homeownerUserId);
      case 'otherUser':
        return user(OTHER_USER);
      case 'staff':
        return user(STAFF);
      case 'consumer':
        return { type: 'system', id: systemActorId('service-execution.technician-assigned') };
      case 'unregisteredSystem':
        return { type: 'system', id: randomUUID() };
    }
  };

  const decision = (s: Staged) => ({
    scopeChangeId: s.change?.id,
    expectedChangeVersion: s.change?.version,
    proposedScopeVersionId: s.change?.proposed_scope_version_id,
  });
  const instruction = () => ({
    instructionReference: 'Homeowner phoned and asked us to sign off.',
    instructionReceivedAt: new Date(),
  });

  const ROWS: readonly Row[] = [
    {
      command: 'createWorkOrder',
      stage: 'ASSIGNMENT',
      input: (s) => ({ assignmentId: s.party.assignmentId }),
      // O-1: the permission is the route's; the command admits any user and exactly its consumer
      allow: {
        assignee: 'OK',
        colleague: 'OK',
        otherTech: 'OK',
        suspendedAssignee: 'OK',
        creator: 'OK',
        otherUser: 'OK',
        staff: 'OK',
        consumer: 'OK',
      },
      deny: { unregisteredSystem: 'TypeError' },
    },
    { command: 'acceptWorkOrder', stage: 'CREATED', input: () => ({}), allow: { assignee: 'OK' } },
    {
      command: 'recordTechnicianFinding',
      stage: 'TECH_REVIEW',
      input: () => ({ description: 'A blocked line.', observedAt: new Date() }),
      allow: { assignee: 'OK' },
    },
    {
      command: 'confirmScope',
      stage: 'TECH_REVIEW',
      input: () => ({ workDescription: 'Clear the line.', price: TEST_PRICE }),
      allow: { assignee: 'OK' },
    },
    { command: 'startWork', stage: 'ARRIVED', input: () => ({}), allow: { assignee: 'OK' } },
    {
      command: 'requestScopeChange',
      stage: 'IN_PROGRESS',
      input: () => ({ workDescription: 'And the trap.', price: TEST_PRICE }),
      allow: { assignee: 'OK' },
    },
    {
      command: 'recordWorkTask',
      stage: 'IN_PROGRESS',
      input: (s) => ({
        scopeVersionId: s.scopeVersionId,
        description: 'Cleared.',
        completedAt: new Date(),
      }),
      allow: { assignee: 'OK' },
    },
    {
      command: 'recordInstalledPart',
      stage: 'IN_PROGRESS',
      input: () => ({ description: 'A trap.', quantity: 1, installedAt: new Date() }),
      allow: { assignee: 'OK' },
    },
    {
      command: 'requestCompletionEvidenceUpload',
      stage: 'IN_PROGRESS',
      input: () => ({ evidenceKind: 'AFTER', contentType: 'image/png', sizeBytes: 5 }),
      allow: { assignee: 'OK' },
    },
    {
      command: 'attachCompletionEvidence',
      stage: 'EVIDENCE_REQUESTED',
      input: (s) => ({ evidenceId: s.evidenceId }),
      allow: { assignee: 'OK' },
    },
    {
      command: 'completeWork',
      stage: 'IN_PROGRESS',
      input: () => ({}),
      // no governed list in this cell (world.policyValues null): refused for a person, OD-W5-08
      allow: { assignee: 'SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED' },
    },
    {
      command: 'approveScopeChange',
      stage: 'SCOPE_CHANGE_PENDING',
      input: decision,
      allow: { creator: 'OK' },
    },
    {
      command: 'rejectScopeChange',
      stage: 'SCOPE_CHANGE_PENDING',
      input: decision,
      allow: { creator: 'OK' },
    },
    {
      command: 'recordRejectionPathChoice',
      stage: 'CUSTOMER_REJECTED',
      input: () => ({ choice: 'RESUME' }),
      allow: { assignee: 'OK' },
    },
    {
      command: 'confirmRejectionPath',
      stage: 'REJECTED_WITH_CHOICE',
      input: () => ({}),
      // G-OPS-006-4: a person independent of the job, as for the staff close (D-5); the route narrows to staff
      allow: { otherTech: 'OK', otherUser: 'OK', staff: 'OK' },
      deny: { consumer: 'TypeError', unregisteredSystem: 'TypeError' },
    },
    {
      command: 'recordCustomerSignoff',
      stage: 'COMPLETED',
      input: instruction,
      // G-W5-09-1: a person independent of the job; the creator signs off through their own command
      allow: { otherTech: 'OK', otherUser: 'OK', staff: 'OK' },
      deny: { consumer: 'TypeError', unregisteredSystem: 'TypeError' },
    },
    {
      // FIX-HO-014 Part 2 (OD-W5-05): only the request's creator signs off their own completed work
      command: 'recordCustomerSignoffAsHomeowner',
      stage: 'COMPLETED',
      // the command requires the version the homeowner read (review MINOR 2026-11-29)
      input: async (s) => ({
        expectedVersion: (
          await app.queries.getWorkOrder({ kind: 'STAFF', userId: STAFF }, s.workOrderId)
        ).version,
      }),
      allow: { creator: 'OK' },
    },
    {
      // FIX-HO-014 Part 3 (OD-W5-05): only the request's creator reports a problem with their completed work
      command: 'recordCustomerConcern',
      stage: 'COMPLETED',
      input: async (s) => ({
        statement: 'The drain still leaks under the sink.',
        expectedVersion: (
          await app.queries.getWorkOrder({ kind: 'STAFF', userId: STAFF }, s.workOrderId)
        ).version,
      }),
      allow: { creator: 'OK' },
    },
    {
      command: 'recordServiceOutcome',
      stage: 'COMPLETED',
      input: () => ({ outcomeCode: 'TEST_RESOLVED' }),
      // no governed list (OD-SVC-002-02): every admitted person is refused for a person
      allow: Object.fromEntries(INDEPENDENT.map((k) => [k, 'SERVICE_OUTCOME_CODES_UNCONFIGURED'])),
      deny: { consumer: 'TypeError', unregisteredSystem: 'TypeError' },
    },
    {
      command: 'closeWorkOrder',
      stage: 'COMPLETED',
      input: () => ({}),
      // closure needs the recorded sign-off (OD-W5-09): COMPLETED cannot close
      allow: Object.fromEntries(INDEPENDENT.map((k) => [k, 'SERVICE_INVALID_STATE_TRANSITION'])),
      deny: { consumer: 'TypeError', unregisteredSystem: 'TypeError' },
    },
    {
      command: 'closeWorkOrderAfterAssignmentEnded',
      stage: 'CUSTOMER_REJECTED',
      input: () => ({ reasonCode: 'TEST_REASON_A' }),
      // OD-SVC-003-02 D-5: a person independent of the job (never the technician, a same-contractor
      // technician or the request's creator); the cell's assignment is live, so the admitted
      // persons meet the rule's refusal, never a forced close (the close itself:
      // ended-assignment-close.integration.test.ts)
      allow: {
        otherTech: 'SERVICE_PRECONDITION_NOT_MET',
        otherUser: 'SERVICE_PRECONDITION_NOT_MET',
        staff: 'SERVICE_PRECONDITION_NOT_MET',
      },
      deny: { consumer: 'TypeError', unregisteredSystem: 'TypeError' },
    },
  ];

  const QUERIES = [
    'getWorkOrder',
    'getCurrentScope',
    'getScopeHistory',
    'getTechnicianFindings',
    'getInstalledParts',
    // FIX-TECH-022 D-3
    'getWorkTasks',
    'getCompletionEvidence',
    'getServiceOutcome',
    'getCustomerApprovalStatus',
    'listMyWorkOrders',
    'getRejectionPath',
    'listWorkOrdersForServiceRequest',
    'listWorkOrdersForHomeowner',
    'listPendingScopeChanges',
    // G-TECH-009-1
    'listUnconfirmedRejectionPaths',
    // OD-SVC-003-02
    'listWorkOrdersWithEndedAssignment',
    // FIX-SVC-007 (the staff lists; who may read them is the route's, held by the API matrix)
    'listNeedsPersonRecords',
    'listRefusedCompletions',
    // FIX-HO-014 Part 3 (the staff list of open statements; who may read it is the route's)
    'listOpenCustomerConcerns',
  ] as const;

  test('the inventory: every command and every query of the application has a row, and every row names one (D-3)', () => {
    fresh();
    expect(ROWS.map((r) => r.command).sort()).toEqual(Object.keys(app.commands).sort());
    expect([...QUERIES].sort()).toEqual(Object.keys(app.queries).sort());
    // the two commands no route reaches (OD-SVC-002-03) are rows like every other
    expect(ROWS.map((r) => r.command)).toEqual(
      expect.arrayContaining(['recordServiceOutcome', 'closeWorkOrder']),
    );
  });

  const executed = { allow: 0, deny: 0 };
  const actors = () => [STAFF, OTHER_USER, colleagueUser, otherTechUser];

  async function seeded(row: Row): Promise<Staged> {
    const p = party();
    if (row.stage === 'ASSIGNMENT') return { party: p, workOrderId: randomUUID() };
    return stage(p, row.stage);
  }

  async function run(row: Row, kind: Kind, s: Staged): Promise<string> {
    const command = app.commands[row.command] as (tx: never, input: unknown) => Promise<unknown>;
    if (kind === 'suspendedAssignee') {
      const rows = world.technicians.get(s.party.technicianUserId) ?? [];
      world.technicians.set(
        s.party.technicianUserId,
        rows.map((r) => ({ ...r, status: 'SUSPENDED' })),
      );
    }
    try {
      const extra = await row.input(s);
      return await codeOf(
        inTx((tx) =>
          command(tx as never, {
            actor: actorOf(kind, s.party),
            operationId: op(),
            workOrderId: s.workOrderId,
            ...extra,
          }),
        ),
      );
    } finally {
      if (kind === 'suspendedAssignee') {
        const rows = world.technicians.get(s.party.technicianUserId) ?? [];
        world.technicians.set(
          s.party.technicianUserId,
          rows.map((r) => ({ ...r, status: 'ACTIVE' })),
        );
      }
    }
  }

  for (const row of ROWS) {
    test(`${row.command}: ${String(KINDS.length)} kinds, admitted ${Object.keys(row.allow).join('+')}`, async () => {
      fresh();
      const mismatches: string[] = [];
      const s = await seeded(row);
      const before =
        row.stage === 'ASSIGNMENT'
          ? undefined
          : await fingerprint(db, readers, s.workOrderId, [
              ...actors(),
              s.party.technicianUserId,
              s.party.homeownerUserId,
            ]);
      for (const kind of KINDS) {
        if (row.allow[kind] !== undefined) continue;
        const wanted =
          row.deny?.[kind] ??
          (kind === 'consumer' || kind === 'unregisteredSystem' ? 'TypeError' : T);
        const got = await run(row, kind, s);
        if (got !== wanted) mismatches.push(`${kind}: ${got} (wanted ${wanted})`);
        executed.deny += 1;
      }
      if (before !== undefined) {
        expect(
          await fingerprint(db, readers, s.workOrderId, [
            ...actors(),
            s.party.technicianUserId,
            s.party.homeownerUserId,
          ]),
        ).toBe(before);
      }
      for (const [kind, wanted] of Object.entries(row.allow) as [Kind, string][]) {
        const own = await seeded(row);
        const got = await run(row, kind, own);
        if (got !== wanted) mismatches.push(`ALLOW ${kind}: ${got} (wanted ${wanted})`);
        executed.allow += 1;
      }
      expect(mismatches).toEqual([]);
    });
  }

  test('the matrix ran every cell', () => {
    const allowed = ROWS.reduce((n, r) => n + Object.keys(r.allow).length, 0);
    expect(executed.allow).toBe(allowed);
    expect(executed.deny).toBe(ROWS.length * KINDS.length - allowed);
  });

  test('a displaced technician (the assignment ended) is refused on every technician command, and nothing is written', async () => {
    fresh();
    const mismatches: string[] = [];
    for (const row of ROWS.filter(
      (r) => r.allow.assignee !== undefined && r.stage !== 'ASSIGNMENT',
    )) {
      const s = await seeded(row);
      endAssignment(world, s.party.assignmentId, new Date(), 'REQUEST_CANCELLED');
      const before = await fingerprint(db, readers, s.workOrderId, [s.party.technicianUserId]);
      const got = await run(row, 'assignee', s);
      if (got !== T) mismatches.push(`${row.command}: ${got}`);
      if ((await fingerprint(db, readers, s.workOrderId, [s.party.technicianUserId])) !== before)
        mismatches.push(`${row.command} wrote`);
    }
    expect(mismatches).toEqual([]);
  });

  describe('D-11 independence (FIX-SVC-002 H-2, H-3)', () => {
    test('G-W5-09-1: what staff record for the homeowner is recorded by nobody with a tie to the job; a failed read is tried again, and another staff member always can', async () => {
      fresh();
      world.outcomeCodes = OUTCOME_CODES;
      const s = await stage(party(), 'COMPLETED');
      const { technicianUserId, homeownerUserId, contractorId, propertyId } = s.party;
      // a former technician of the company, a member without a technician row, somebody of the home
      const [former, office, neighbour] = [op(), op(), op()];
      world.technicians.set(former, [{ technicianId: op(), contractorId, status: 'INACTIVE' }]);
      world.memberships.set(office, [contractorId]);
      world.propertyAccess.set(neighbour, [propertyId]);
      const tied = [technicianUserId, homeownerUserId, former, office, neighbour];
      // the three in the order a job needs them, each by a different independent person
      for (const [command, input] of [
        ['recordCustomerSignoff', instruction()],
        ['recordServiceOutcome', { outcomeCode: 'TEST_RESOLVED' }],
        ['closeWorkOrder', {}],
      ] as const) {
        const recorder = op();
        const people = [...tied, recorder];
        const fn = app.commands[command] as (tx: never, input: unknown) => Promise<unknown>;
        const by = (userId: string, operationId = op()) =>
          codeOf(
            inTx((tx) =>
              fn(tx as never, {
                actor: user(userId),
                operationId,
                workOrderId: s.workOrderId,
                ...input,
              }),
            ),
          );
        const before = await fingerprint(db, readers, s.workOrderId, people);
        for (const userId of tied) expect(await by(userId), `${command} ${userId}`).toBe(T);
        const operationId = op();
        for (const fault of [
          'failTechnicians',
          'failFulfillment',
          'failPropertyAccess',
          'failMemberships',
        ] as const) {
          world[fault] = true;
          try {
            expect(await by(recorder, operationId), `${command} ${fault}`).toBe(
              'SERVICE_PORT_UNAVAILABLE',
            );
          } finally {
            world[fault] = false;
          }
        }
        expect(await fingerprint(db, readers, s.workOrderId, people)).toBe(before);
        // the same person sends the same operation again once the facts can be read
        expect(await by(recorder, operationId), command).toBe('OK');
      }
      const view = await app.queries.getWorkOrder({ kind: 'STAFF', userId: STAFF }, s.workOrderId);
      expect(view.state).toBe('CLOSED');
    });

    test("F-1 (review M1: every Supply status): the work order's own technician, signed in as a person, can neither confirm the path nor record the sign-off, outcome or closure, whatever their row status; nothing is written", async () => {
      fresh();
      // review M1: every Supply status (the row is the same person whatever its status)
      for (const status of SUPPLY_STATUSES) {
        for (const [command, target, input] of [
          ['confirmRejectionPath', 'REJECTED_WITH_CHOICE', {}],
          ['recordCustomerSignoff', 'COMPLETED', instruction()],
          ['recordServiceOutcome', 'COMPLETED', { outcomeCode: 'TEST_RESOLVED' }],
          ['closeWorkOrder', 'COMPLETED', {}],
        ] as const) {
          world.outcomeCodes = OUTCOME_CODES;
          const s = await stage(party(), target);
          const rows = world.technicians.get(s.party.technicianUserId) ?? [];
          world.technicians.set(
            s.party.technicianUserId,
            rows.map((r) => ({ ...r, status })),
          );
          const before = await fingerprint(db, readers, s.workOrderId, [s.party.technicianUserId]);
          const fn = app.commands[command] as (tx: never, input: unknown) => Promise<unknown>;
          expect(
            await codeOf(
              inTx((tx) =>
                fn(tx as never, {
                  actor: user(s.party.technicianUserId),
                  operationId: op(),
                  workOrderId: s.workOrderId,
                  ...input,
                }),
              ),
            ),
            `${command} ${status}`,
          ).toBe(T);
          expect(await fingerprint(db, readers, s.workOrderId, [s.party.technicianUserId])).toBe(
            before,
          );
        }
      }
    }, 180_000);

    test("F-2 (OD-SVC-005-01, fail closed): the request's creator who is also the work order's technician can neither approve nor reject its scope change", async () => {
      fresh();
      for (const [command, status] of [
        ['approveScopeChange', 'ACTIVE'],
        ['rejectScopeChange', 'ACTIVE'],
        // review M1: the row's status does not make the creator another person
        ['approveScopeChange', 'INACTIVE'],
        ['rejectScopeChange', 'SUSPENDED'],
      ] as const) {
        const shared = randomUUID();
        const p = seedAssignment(world, {
          appointmentState: 'ARRIVED',
          technicianUserId: shared,
          homeownerUserId: shared,
        });
        const s = await stage(p, 'SCOPE_CHANGE_PENDING');
        world.technicians.set(
          shared,
          (world.technicians.get(shared) ?? []).map((r) => ({ ...r, status })),
        );
        const before = await fingerprint(db, readers, s.workOrderId, [shared]);
        expect(
          await codeOf(
            inTx((tx) =>
              app.commands[command](tx, {
                actor: user(shared),
                operationId: op(),
                workOrderId: s.workOrderId,
                ...decision(s),
              }),
            ),
          ),
          `${command} ${status}`,
        ).toBe(T);
        expect(await fingerprint(db, readers, s.workOrderId, [shared])).toBe(before);
      }
    });

    test('review M1: a technician row Supply does not know cannot be proved independent (refused); a row no user claimed is nobody (another person may act)', async () => {
      fresh();
      const s = await stage(party(), 'REJECTED_WITH_CHOICE');
      const rows = world.technicians.get(s.party.technicianUserId) ?? [];
      world.technicians.delete(s.party.technicianUserId);
      const confirm = () =>
        codeOf(
          inTx((tx) =>
            app.commands.confirmRejectionPath(tx, {
              actor: user(STAFF),
              operationId: op(),
              workOrderId: s.workOrderId,
            }),
          ),
        );
      const before = await fingerprint(db, readers, s.workOrderId, [STAFF]);
      expect(await confirm()).toBe(T);
      expect(await fingerprint(db, readers, s.workOrderId, [STAFF])).toBe(before);
      world.unclaimedTechnicians.add(s.party.technicianId);
      expect(await confirm()).toBe('OK');
      world.technicians.set(s.party.technicianUserId, rows);
    });

    test('a Supply read that fails during the independence check is the retryable port error, never a pass', async () => {
      fresh();
      const s = await stage(party(), 'REJECTED_WITH_CHOICE');
      world.failTechnicians = true;
      expect(
        await codeOf(
          inTx((tx) =>
            app.commands.confirmRejectionPath(tx, {
              actor: user(STAFF),
              operationId: op(),
              workOrderId: s.workOrderId,
            }),
          ),
        ),
      ).toBe('SERVICE_PORT_UNAVAILABLE');
    });
  });

  describe('FIX-HO-012 D-2: the approval status states who may decide now, by the decision commands own steps', () => {
    type Rights = readonly [boolean, boolean];
    const rights = async (viewer: WorkOrderViewer, id: string): Promise<Rights> => {
      const status = await app.queries.getCustomerApprovalStatus(viewer, id);
      return [status.can_approve_scope_change, status.can_reject_scope_change];
    };
    const decide = (
      s: Staged,
      actorUserId: string,
      command: 'approveScopeChange' | 'rejectScopeChange',
    ) =>
      codeOf(
        inTx((tx) =>
          app.commands[command](tx, {
            actor: user(actorUserId),
            operationId: op(),
            workOrderId: s.workOrderId,
            ...decision(s),
          }),
        ),
      );

    test('the creator is offered both, and the command accepts; any other viewer is offered nothing, and the command refuses', async () => {
      fresh();
      for (const command of ['approveScopeChange', 'rejectScopeChange'] as const) {
        const s = await stage(party(), 'SCOPE_CHANGE_PENDING');
        const creator: WorkOrderViewer = { kind: 'HOMEOWNER', userId: s.party.homeownerUserId };
        expect(await rights(creator, s.workOrderId)).toEqual([true, true]);
        for (const viewer of [
          { kind: 'HOMEOWNER', userId: OTHER_USER },
          { kind: 'HOMEOWNER', userId: s.party.technicianUserId },
          { kind: 'TECHNICIAN', userId: s.party.technicianUserId },
          { kind: 'STAFF', userId: STAFF },
        ] as const) {
          expect(await rights(viewer, s.workOrderId), `${viewer.kind} ${command}`).toEqual([
            false,
            false,
          ]);
        }
        expect(await decide(s, OTHER_USER, command)).toBe(T);
        expect(await decide(s, s.party.homeownerUserId, command)).toBe('OK');
        // decided: nothing is offered any more, and the command refuses a second answer
        expect(await rights(creator, s.workOrderId)).toEqual([false, false]);
        expect(await decide(s, s.party.homeownerUserId, command)).toBe(
          'SERVICE_INVALID_STATE_TRANSITION',
        );
      }
    });

    test('OD-SVC-005-01 (fail closed): the creator who is the work order technician is offered nothing, as the command refuses', async () => {
      fresh();
      const shared = randomUUID();
      const p = seedAssignment(world, {
        appointmentState: 'ARRIVED',
        technicianUserId: shared,
        homeownerUserId: shared,
      });
      const s = await stage(p, 'SCOPE_CHANGE_PENDING');
      expect(await rights({ kind: 'HOMEOWNER', userId: shared }, s.workOrderId)).toEqual([
        false,
        false,
      ]);
      expect(await decide(s, shared, 'approveScopeChange')).toBe(T);
    });

    test('review M1: once the assignment ended the change is offered to nobody, as the command refuses', async () => {
      fresh();
      const s = await stage(party(), 'SCOPE_CHANGE_PENDING');
      endAssignment(world, s.party.assignmentId, new Date(), 'REQUEST_CANCELLED');
      const creator: WorkOrderViewer = { kind: 'HOMEOWNER', userId: s.party.homeownerUserId };
      expect(await rights(creator, s.workOrderId)).toEqual([false, false]);
      expect(await decide(s, s.party.homeownerUserId, 'rejectScopeChange')).toBe(T);
      // the change itself is still read (OD-W5-06 A: it stays pending and surfaces to a person)
      expect(
        (await app.queries.getCustomerApprovalStatus(creator, s.workOrderId)).pending,
      ).not.toBe(null);
    });

    test('S6: a failed port read while a decision is possible is the retryable port error, never a pass or a refusal; with nothing to decide no port is asked', async () => {
      fresh();
      const s = await stage(party(), 'SCOPE_CHANGE_PENDING');
      const creator: WorkOrderViewer = { kind: 'HOMEOWNER', userId: s.party.homeownerUserId };
      world.failFulfillment = true;
      expect(await codeOf(app.queries.getCustomerApprovalStatus(creator, s.workOrderId))).toBe(
        'SERVICE_PORT_UNAVAILABLE',
      );
      world.failFulfillment = false;
      world.failTechnicians = true;
      expect(await codeOf(app.queries.getCustomerApprovalStatus(creator, s.workOrderId))).toBe(
        'SERVICE_PORT_UNAVAILABLE',
      );
      world.failTechnicians = false;
      const quiet = await stage(party(), 'IN_PROGRESS');
      world.failFulfillment = true;
      world.failTechnicians = true;
      expect(
        await rights({ kind: 'HOMEOWNER', userId: quiet.party.homeownerUserId }, quiet.workOrderId),
      ).toEqual([false, false]);
      world.failFulfillment = false;
      world.failTechnicians = false;
    });
  });

  describe('FIX-HO-014 D-2 (OD-W7-09 placeholder C): only the request creator reads the completed work as text', () => {
    /** A work order of `p` in progress with one finding and one part, then completed. */
    async function completedWithRecord(p: Party) {
      const s = await stage(p, 'IN_PROGRESS');
      const id = s.workOrderId;
      const commands = app.commands;
      const finding = await inTx((tx) =>
        commands.recordTechnicianFinding(
          tx,
          tech(p, id, { description: 'The trap was cracked.', observedAt: new Date() }),
        ),
      );
      const part = await inTx((tx) =>
        commands.recordInstalledPart(
          tx,
          tech(p, id, { description: 'P-trap', quantity: 1, installedAt: new Date() }),
        ),
      );
      // review MINOR-1: a corrected finding and part, each replaced by a later row
      const oldFinding = await inTx((tx) =>
        commands.recordTechnicianFinding(
          tx,
          tech(p, id, { description: 'The trap looked loose.', observedAt: new Date() }),
        ),
      );
      const fixedFinding = await inTx((tx) =>
        commands.recordTechnicianFinding(
          tx,
          tech(p, id, {
            description: 'The trap was split along the seam.',
            observedAt: new Date(),
            supersedesFindingId: (oldFinding.data.finding as { id: string }).id,
          }),
        ),
      );
      const oldPart = await inTx((tx) =>
        commands.recordInstalledPart(
          tx,
          tech(p, id, { description: 'Washer', quantity: 3, installedAt: new Date() }),
        ),
      );
      const fixedPart = await inTx((tx) =>
        commands.recordInstalledPart(
          tx,
          tech(p, id, {
            description: 'Washer, 1.5 inch',
            quantity: 2,
            installedAt: new Date(),
            supersedesInstalledPartId: (oldPart.data.installed_part as { id: string }).id,
          }),
        ),
      );
      const before = { kind: 'HOMEOWNER', userId: p.homeownerUserId } as WorkOrderViewer;
      const early = [
        await codeOf(app.queries.getTechnicianFindings(before, id)),
        await codeOf(app.queries.getInstalledParts(before, id)),
      ];
      const asked = await inTx((tx) =>
        commands.requestCompletionEvidenceUpload(
          tx,
          tech(p, id, { evidenceKind: 'AFTER', contentType: 'image/jpeg', sizeBytes: 10 }),
        ),
      );
      const evidenceId = (asked.data.evidence as { id: string }).id;
      world.store.put(`work-orders/${id}/after/${evidenceId}`, {
        contentType: 'image/jpeg',
        sizeBytes: 10,
      });
      await inTx((tx) => commands.attachCompletionEvidence(tx, tech(p, id, { evidenceId })));
      world.policyValues = CONDITIONS;
      try {
        await inTx((tx) => commands.completeWork(tx, tech(p, id)));
      } finally {
        world.policyValues = null;
      }
      return {
        id,
        early,
        finding: (finding.data.finding as { id: string }).id,
        part: (part.data.installed_part as { id: string }).id,
        fixedFinding: (fixedFinding.data.finding as { id: string }).id,
        fixedPart: (fixedPart.data.installed_part as { id: string }).id,
      };
    }

    test('the creator reads the findings, parts and outcome of completed work, with no write statement; before completion the findings and parts are refused', async () => {
      fresh();
      const p = party();
      const done = await completedWithRecord(p);
      // before completion: the non-participant answer, even for the creator
      expect(done.early).toEqual([T, T]);
      const creator: WorkOrderViewer = { kind: 'HOMEOWNER', userId: p.homeownerUserId };
      const findings = await app.queries.getTechnicianFindings(creator, done.id);
      // review MINOR-1: the server lists only the current rows to the household
      expect(findings.findings.map((f) => [f.id, f.description, f.source_type])).toEqual([
        [done.finding, 'The trap was cracked.', 'TECHNICIAN_CONFIRMED'],
        [done.fixedFinding, 'The trap was split along the seam.', 'TECHNICIAN_CONFIRMED'],
      ]);
      expect(findings).toMatchObject({
        can_record_finding: false,
        correctable_finding_ids: [],
        can_accept_work_order: false,
      });
      const parts = await app.queries.getInstalledParts(creator, done.id);
      expect(parts.parts.map((x) => [x.id, x.description, x.quantity])).toEqual([
        [done.part, 'P-trap', 1],
        [done.fixedPart, 'Washer, 1.5 inch', 2],
      ]);
      expect(parts).toMatchObject({ can_record_part: false, correctable_part_ids: [] });
      expect((await app.queries.getServiceOutcome(creator, done.id)).outcome).toBe(null);
      // the technician's own reads are unchanged
      const assignee: WorkOrderViewer = { kind: 'TECHNICIAN', userId: p.technicianUserId };
      // the technician still reads every row, superseded ones included (invariant 6)
      expect((await app.queries.getTechnicianFindings(assignee, done.id)).findings).toHaveLength(3);
      expect((await app.queries.getInstalledParts(assignee, done.id)).parts).toHaveLength(3);
    });

    test('every other household viewer (a member or co-owner who did not book, a later owner, another household) is refused alike for all three reads', async () => {
      fresh();
      const p = party();
      const done = await completedWithRecord(p);
      const other: WorkOrderViewer = { kind: 'HOMEOWNER', userId: OTHER_USER };
      for (const read of [
        app.queries.getTechnicianFindings,
        app.queries.getInstalledParts,
        app.queries.getServiceOutcome,
      ]) {
        expect(await codeOf(read(other, done.id))).toBe(T);
        // an unknown work order answers the same
        expect(await codeOf(read(other, randomUUID()))).toBe(T);
      }
    });

    test('the creator keeps reading in CUSTOMER_REVIEW and CLOSED; staff and the outcome after the person path', async () => {
      fresh();
      world.outcomeCodes = OUTCOME_CODES;
      const p = party();
      const done = await completedWithRecord(p);
      const creator: WorkOrderViewer = { kind: 'HOMEOWNER', userId: p.homeownerUserId };
      await inTx((tx) =>
        app.commands.recordCustomerSignoff(tx, {
          actor: user(STAFF),
          operationId: op(),
          workOrderId: done.id,
          ...instruction(),
        }),
      );
      expect((await app.queries.getWorkOrder(creator, done.id)).state).toBe('CUSTOMER_REVIEW');
      expect((await app.queries.getInstalledParts(creator, done.id)).parts).toHaveLength(2);
      await inTx((tx) =>
        app.commands.recordServiceOutcome(tx, {
          actor: user(STAFF),
          operationId: op(),
          workOrderId: done.id,
          outcomeCode: 'TEST_RESOLVED',
          summary: 'The trap was replaced.',
        }),
      );
      await inTx((tx) =>
        app.commands.closeWorkOrder(tx, {
          actor: user(STAFF),
          operationId: op(),
          workOrderId: done.id,
        }),
      );
      expect((await app.queries.getWorkOrder(creator, done.id)).state).toBe('CLOSED');
      expect((await app.queries.getTechnicianFindings(creator, done.id)).findings).toHaveLength(2);
      expect((await app.queries.getServiceOutcome(creator, done.id)).outcome).toMatchObject({
        summary: 'The trap was replaced.',
      });
      const other: WorkOrderViewer = { kind: 'HOMEOWNER', userId: OTHER_USER };
      expect(await codeOf(app.queries.getServiceOutcome(other, done.id))).toBe(T);
      const staff: WorkOrderViewer = { kind: 'STAFF', userId: STAFF };
      expect((await app.queries.getServiceOutcome(staff, done.id)).outcome).not.toBe(null);
    });

    test('S6: a failed Fulfillment read is the retryable port error for the household, never a pass; a staff viewer, who needs no creator fact, still reads', async () => {
      fresh();
      const p = party();
      const done = await completedWithRecord(p);
      const creator: WorkOrderViewer = { kind: 'HOMEOWNER', userId: p.homeownerUserId };
      world.failFulfillment = true;
      try {
        for (const read of [
          app.queries.getTechnicianFindings,
          app.queries.getInstalledParts,
          app.queries.getServiceOutcome,
        ]) {
          expect(await codeOf(read(creator, done.id))).toBe('SERVICE_PORT_UNAVAILABLE');
          // review NIT-2: the creator step is the household's only; staff are not asked about it
          expect(await codeOf(read({ kind: 'STAFF', userId: STAFF }, done.id))).toBe('OK');
        }
      } finally {
        world.failFulfillment = false;
      }
    });
  });

  describe('queries: who may read what (the route authorises the permission; the query re-checks the technician)', () => {
    const viewers = (p: Party) => ({
      assignee: { kind: 'TECHNICIAN', userId: p.technicianUserId } as WorkOrderViewer,
      colleague: { kind: 'TECHNICIAN', userId: colleagueUser } as WorkOrderViewer,
      otherTech: { kind: 'TECHNICIAN', userId: otherTechUser } as WorkOrderViewer,
      homeowner: { kind: 'HOMEOWNER', userId: p.homeownerUserId } as WorkOrderViewer,
      staff: { kind: 'STAFF', userId: STAFF } as WorkOrderViewer,
    });
    const PER_VIEWER = [
      'getWorkOrder',
      'getCurrentScope',
      'getScopeHistory',
      'getTechnicianFindings',
      'getInstalledParts',
      'getWorkTasks',
      'getCompletionEvidence',
      'getServiceOutcome',
      'getCustomerApprovalStatus',
      'getRejectionPath',
    ] as const;
    // OD-W5-10: the homeowner reads no technician finding and no evidence; FIX-TECH-011: no installed
    // part either (the homeowner's view of completed work is OD-W7-09)
    const HOMEOWNER_REFUSED = new Set([
      'getTechnicianFindings',
      'getInstalledParts',
      // FIX-TECH-022 D-3: no household task view is asked for
      'getWorkTasks',
      'getCompletionEvidence',
    ]);

    test('every per-viewer query: the assignee, the homeowner and staff read; a colleague, another company, a suspended or displaced assignee and an unknown id answer the one refusal', async () => {
      fresh();
      const p = party();
      const s = await stage(p, 'IN_PROGRESS');
      const v = viewers(p);
      const mismatches: string[] = [];
      for (const query of PER_VIEWER) {
        const read = app.queries[query] as (
          viewer: WorkOrderViewer,
          id: string,
        ) => Promise<unknown>;
        for (const [name, viewer] of Object.entries(v)) {
          const wanted =
            name === 'colleague' || name === 'otherTech'
              ? T
              : name === 'homeowner' && HOMEOWNER_REFUSED.has(query)
                ? T
                : 'OK';
          const got = await codeOf(read(viewer, s.workOrderId));
          if (got !== wanted) mismatches.push(`${query} ${name}: ${got} (wanted ${wanted})`);
        }
        // an unknown id: the one refusal for a technician or homeowner; staff are told it is not found
        for (const [name, wanted] of [
          ['assignee', T],
          ['homeowner', T],
          ['staff', 'SERVICE_WORK_ORDER_NOT_FOUND'],
        ] as const) {
          const got = await codeOf(read(v[name], randomUUID()));
          if (got !== wanted) mismatches.push(`${query} unknown ${name}: ${got}`);
        }
      }
      // a suspended assignee, then a displaced one, read nothing
      const rows = world.technicians.get(p.technicianUserId) ?? [];
      world.technicians.set(
        p.technicianUserId,
        rows.map((r) => ({ ...r, status: 'SUSPENDED' })),
      );
      for (const query of PER_VIEWER) {
        const read = app.queries[query] as (
          viewer: WorkOrderViewer,
          id: string,
        ) => Promise<unknown>;
        const got = await codeOf(read(v.assignee, s.workOrderId));
        if (got !== T) mismatches.push(`${query} suspended: ${got}`);
      }
      world.technicians.set(p.technicianUserId, rows);
      endAssignment(world, p.assignmentId, new Date(), 'STAFF_TAKEOVER');
      for (const query of PER_VIEWER) {
        const read = app.queries[query] as (
          viewer: WorkOrderViewer,
          id: string,
        ) => Promise<unknown>;
        const got = await codeOf(read(v.assignee, s.workOrderId));
        if (got !== T) mismatches.push(`${query} displaced: ${got}`);
        // the homeowner keeps their history after the end (FIX-SVC-002 D-23)
        if (!HOMEOWNER_REFUSED.has(query)) {
          const own = await codeOf(read(v.homeowner, s.workOrderId));
          if (own !== 'OK') mismatches.push(`${query} homeowner after the end: ${own}`);
        }
      }
      expect(mismatches).toEqual([]);
    });

    test('the lists: a technician sees only their own ACTIVE rows in the contractor named; the request list, the pending list and the awaiting rejection paths carry no viewer (route-authorised)', async () => {
      fresh();
      const p = party();
      const s = await stage(p, 'SCOPE_CHANGE_PENDING');
      const ids = async (userId: string, contractorId: string) =>
        (await app.queries.listMyWorkOrders(userId, contractorId)).work_orders.map((w) => w.id);
      expect(await ids(p.technicianUserId, p.contractorId)).toEqual([s.workOrderId]);
      expect(await ids(colleagueUser, p.contractorId)).toEqual([]);
      expect(await ids(p.technicianUserId, randomUUID())).toEqual([]);
      for (const list of ['listWorkOrdersForServiceRequest', 'listWorkOrdersForHomeowner'] as const)
        expect(
          (await app.queries[list](p.requestId)).work_orders.map((w) => w.id),
          list,
        ).toEqual([s.workOrderId]);
      const pending = await app.queries.listPendingScopeChanges();
      expect(pending.pending.map((item) => item.work_order.id)).toContain(s.workOrderId);
      // G-TECH-009-1: the awaiting rejection paths carry no viewer either (route-authorised)
      const r = await stage(party(), 'REJECTED_WITH_CHOICE');
      const listed = [];
      for (let after: string | undefined, more = true; more;) {
        const page = await app.queries.listUnconfirmedRejectionPaths(after);
        listed.push(...page.rejection_paths.map((row) => row.work_order_id));
        more = page.next_after !== null;
        after = page.next_after ?? undefined;
      }
      expect(listed).toContain(r.workOrderId);
      expect(listed).not.toContain(s.workOrderId);
    });
  });
});
