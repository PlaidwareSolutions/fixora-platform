import { randomUUID } from 'node:crypto';

import { type Money, money } from '@fixora/money';
import type { Database, Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import {
  forgetTestReadStart,
  postdateTestCallReads,
  rewriteCallAnswer,
  savesCallAnswer,
} from '@fixora/platform-payments/testing';
import { type AuditEventInput, recordAuditEvent } from '@fixora/platform-audit';
import {
  NOOP_TELEMETRY,
  type Telemetry,
  createLogger,
  createMemorySink,
} from '@fixora/platform-observability';
import type { RegisteredPaymentProviders } from '@fixora/platform-payments';
import { noActiveVersionError } from '@fixora/platform-policy';

import {
  type ApprovedScopeView,
  type CommerceApplication,
  type CommercePolicyPort,
  type FollowUp,
  type PayeeBlockState,
  type PaymentParties,
  type CommerceEventActor,
  type CommerceFact,
  type CommerceOutbox,
  type PayeeCompanyPort,
  type TechnicianWorkPort,
  type TransitionSink,
  type WorkOrderClaimState,
  type WorkRecord,
  PAYOUT_RELEASE_POLICY_NAME,
  PLATFORM_FEE_POLICY_NAME,
  REFUND_POLICY_NAME,
  composeCommerceApplication,
  payoutReleasePolicy,
  platformFeePolicy,
  refundPolicy,
} from '../../contracts/application.js';
import type { PayeeStatusWord } from '../../domain/aggregates/model.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import { customerReferenceIntentRepository } from '../../infrastructure/repositories/customer-reference-repository.js';
import { intentRepository } from '../../infrastructure/repositories/intent-repository.js';
import { itemSettlementRepository } from '../../infrastructure/repositories/item-settlement-repository.js';
import { keptHoldRepository } from '../../infrastructure/repositories/kept-hold-repository.js';
import { operationRepository } from '../../infrastructure/repositories/operation-repository.js';
import { paymentRepository } from '../../infrastructure/repositories/payment-repository.js';
import { unreadableEventRepository } from '../../infrastructure/repositories/unreadable-event-repository.js';
import { payeeStatusRepository } from '../../infrastructure/repositories/payee-status-repository.js';
import { payeeReferenceRepository } from '../../infrastructure/repositories/payout-release-repository.js';
import {
  customerPaymentProfileRepository,
  providerEventRepository,
  reconciliationRepository,
} from '../../infrastructure/repositories/records-repositories.js';
import { RECONCILIATION_KINDS } from './advance.js';
import { assignmentStandingOf } from './assignment-standing.js';
import { TAKEN_BACK_SETTLES_MS } from './hold-release.js';
import { COMMERCE_COMMANDS_COUNTER, type CommerceRuntime } from './runtime.js';

/**
 * Test support of the FIX-COM-002 command suites (test-only). In-memory stand-ins for the ports the
 * composition root implements (Service Execution's approved scope, Fulfillment and Supply's parties,
 * Customer & Identity's memberships, Trust & Risk's policy, evaluated by the REAL definitions) and a
 * recording sink; the repositories, the audit table, the call record and the database are real. The
 * suite passes the scripted provider in, because the lint rule lets only test files import a
 * `/testing` entry.
 */

export const usd = (minor: bigint): Money => money(minor, 'USD');

/** A test fee rate: no founder value (OD-W6-05: the percentage is not decided). */
export const TEST_FEE_BPS = 1_000;

export interface World {
  readonly scopes: Map<string, ApprovedScopeView>;
  readonly parties: Map<string, PaymentParties>;
  readonly memberships: Map<string, string[]>;
  /** Colleagues who are no longer staff. */
  readonly formerStaff: Set<string>;
  /** The active versions in this stand-in for Trust & Risk; absent means no active version. */
  readonly policies: Map<
    string,
    { readonly version: number; readonly values: Record<string, unknown> }
  >;
  readonly recorded: {
    records: readonly TransitionRecord[];
    operation: string;
    actor: CommerceEventActor;
    facts: readonly CommerceFact[];
  }[];
  readonly portCalls: { inTransaction: boolean }[];
  /**
   * FIX-COM-002 Part 3: Trust & Risk's block state of each payee, as the stand-in answers it; a payee
   * not listed is UNKNOWN (fail closed), so a test names CLEAR explicitly.
   */
  readonly risk: Map<string, PayeeBlockState>;
  /** G-COM-004-3: Trust & Risk's own claim answer per work order; one not listed has no claim. */
  readonly claims: Map<string, WorkOrderClaimState>;
  /** FIX-COM-005 box 4: the photos, parts and visits of each work order. */
  readonly records: Map<string, readonly WorkRecord[]>;
  failScope: boolean;
  /** Runs once a work order was read, before its answer is used: what another domain commits then. */
  afterScopeRead?: () => void;
  /** Why the assignment of this request ended; its standing then follows the real rule. */
  readonly assignmentEnds: Map<string, string>;
  /** When the assignment of a service request ended; long ago when not set. */
  readonly assignmentEndedAt: Map<string, Date | null>;
  /**
   * FIX-COM-005 D-10: what the stand-in's decision says instead of the truth, per policy (a
   * placeholder version label, or another policy's name); absent, the decision is the active one.
   */
  readonly decisionOverrides: Map<
    string,
    { readonly policyVersion?: string; readonly policyName?: string }
  >;
  /** The policies evaluated for the record, in order; a preview adds none. */
  decisions: string[];
  previewFails: boolean;
  /** Runs just before a recorded decision is made, after any preview. */
  beforeDecision?: () => void;
  /** The clock every command and advance reads; tests move it. */
  now: Date;
}

export function newWorld(): World {
  return {
    scopes: new Map(),
    parties: new Map(),
    memberships: new Map(),
    formerStaff: new Set(),
    policies: new Map(),
    recorded: [],
    portCalls: [],
    risk: new Map(),
    claims: new Map(),
    records: new Map(),
    failScope: false,
    assignmentEnds: new Map(),
    assignmentEndedAt: new Map(),
    decisionOverrides: new Map(),
    decisions: [],
    previewFails: false,
    now: new Date('2026-11-27T10:00:00.000Z'),
  };
}

const DEFINITIONS = {
  [PLATFORM_FEE_POLICY_NAME]: platformFeePolicy,
  [REFUND_POLICY_NAME]: refundPolicy,
  [PAYOUT_RELEASE_POLICY_NAME]: payoutReleasePolicy,
} as const;

function policyOf(world: World): Required<CommercePolicyPort> {
  const answer = (request: { readonly policyName: string; readonly context: unknown }) => {
    const active = world.policies.get(request.policyName);
    if (active === undefined) throw noActiveVersionError();
    const definition = DEFINITIONS[request.policyName as keyof typeof DEFINITIONS];
    const evaluation = definition.evaluate(request.context as never, active.values as never);
    const override = world.decisionOverrides.get(request.policyName);
    return {
      policyName: override?.policyName ?? request.policyName,
      policyVersion: override?.policyVersion ?? `v${String(active.version)}`,
      outcome: evaluation.outcome,
      reasonCodes: evaluation.reasons,
    };
  };
  return {
    evaluate: (request) =>
      Promise.resolve().then(() => {
        world.beforeDecision?.();
        world.decisions.push(request.policyName);
        return { decisionId: randomUUID(), ...answer(request) };
      }),
    // as Trust & Risk's own preview: the same answer, and no decision
    preview: (request) =>
      Promise.resolve().then(() => {
        if (world.previewFails) throw new Error('the preview is unavailable');
        return answer(request);
      }),
    valuesOf: (decision) => {
      const active = world.policies.get(decision.policyName);
      if (active === undefined) return Promise.reject(new Error('no such version'));
      return Promise.resolve(active.values as Record<string, number>);
    },
  };
}

export function recordingSink(world: World): TransitionSink {
  return {
    kind: 'TEST',
    record: (_tx, records, context) => {
      world.recorded.push({
        records,
        operation: context.operation,
        actor: context.actor,
        facts: context.facts,
      });
      return Promise.resolve();
    },
  };
}

type Commands = CommerceApplication['commands'];
type Unseen<K extends 'authorizePayment' | 'adjustAuthorization'> = (
  tx: Transaction,
  input: Omit<Parameters<Commands[K]>[1], 'scopeVersionId'> & { readonly scopeVersionId?: unknown },
) => ReturnType<Commands[K]>;

/**
 * The application of a test. A caller of the product must name the approved scope version the payer read
 * (G-COM-005-33); a test that is about something else may leave it out, and then it is not compared.
 */
export type TestApplication = Omit<CommerceApplication, 'commands'> & {
  readonly commands: Omit<Commands, 'authorizePayment' | 'adjustAuthorization'> & {
    readonly authorizePayment: Unseen<'authorizePayment'>;
    readonly adjustAuthorization: Unseen<'adjustAuthorization'>;
  };
};

export function composeFor(
  database: Database,
  world: World,
  providers: RegisteredPaymentProviders | undefined,
  options: {
    readonly insideTransaction?: () => boolean;
    /** FIX-COM-004: the real outbox writer over this outbox instead of the recording sink. */
    readonly outbox?: CommerceOutbox;
    /** FIX-COM-002 Part 3: compose no risk-hold port (every payout's risk hold is unknown). */
    readonly noRiskPort?: boolean;
    readonly noClaimsPort?: boolean;
    /** FIX-TECH-013: the caller's completed work in a company (absent: not composed). */
    readonly technicianWork?: TechnicianWorkPort;
    /** FIX-COM-006 Part 2 (P2-D13): a recording telemetry instead of none. */
    readonly telemetry?: Telemetry;
    /** G-COM-005-5: where the log goes, for a test that reads it. */
    readonly logSink?: ReturnType<typeof createMemorySink>;
    /** FIX-HO-013 Part 2 (P2-1): the provider's public browser key of the card-entry answer. */
    readonly entryClientKey?: string;
    /** FIX-COM-002 Part 11: Supply's `contractorExists` (absent: not composed). */
    readonly payeeCompanies?: PayeeCompanyPort;
  } = {},
): TestApplication {
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink: options.logSink ?? createMemorySink(),
  });
  const note = (): void => {
    world.portCalls.push({ inTransaction: options.insideTransaction?.() ?? false });
  };
  const app: unknown = composeCommerceApplication({
    database,
    logger,
    ...(options.telemetry === undefined ? {} : { telemetry: options.telemetry }),
    ...(providers === undefined ? {} : { providers }),
    ...(options.entryClientKey === undefined ? {} : { entryClientKey: options.entryClientKey }),
    approvedScope: {
      approvedScope: (workOrderId) => {
        note();
        if (world.failScope) return Promise.reject(new Error('service execution down'));
        const scope = world.scopes.get(workOrderId);
        world.afterScopeRead?.();
        return Promise.resolve(scope);
      },
    },
    parties: {
      partiesOfRequest: (id, _assignmentId, workCompleted) => {
        note();
        const parties = world.parties.get(id);
        const endReason = world.assignmentEnds.get(id);
        if (parties === undefined || endReason === undefined) {
          return Promise.resolve(parties ?? null);
        }
        // long enough ago that no request from before it is still running, unless a test says otherwise
        const endedAt =
          world.assignmentEndedAt.get(id) ??
          new Date(world.now.getTime() - TAKEN_BACK_SETTLES_MS - 1);
        const ended = { endedAt, endReason };
        return Promise.resolve({
          ...parties,
          assignmentStanding: assignmentStandingOf(ended, workCompleted),
          assignmentEndedAt: endedAt,
        });
      },
    },
    memberships: {
      organizationsOf: (userId) => {
        note();
        return Promise.resolve(world.memberships.get(userId) ?? []);
      },
    },
    staffStanding: {
      maySettleAlerts: (_tx, userId) => Promise.resolve(!world.formerStaff.has(userId)),
    },
    policy: policyOf(world),
    workRecords: {
      recordsOf: ({ workOrderId }) => {
        note();
        return Promise.resolve(world.records.get(workOrderId) ?? []);
      },
    },
    ...(options.noRiskPort === true
      ? {}
      : {
          riskHolds: {
            payeeBlockState: (payeeOrganizationId: string) => {
              note();
              return Promise.resolve(world.risk.get(payeeOrganizationId) ?? 'UNKNOWN');
            },
          },
        }),
    ...(options.noClaimsPort === true
      ? {}
      : {
          workOrderClaims: {
            openClaimState: (workOrderId: string) => {
              note();
              return Promise.resolve(world.claims.get(workOrderId) ?? 'NONE');
            },
          },
        }),
    ...(options.technicianWork === undefined ? {} : { technicianWork: options.technicianWork }),
    ...(options.payeeCompanies === undefined ? {} : { payeeCompanies: options.payeeCompanies }),
    ...(options.outbox === undefined
      ? { transitions: recordingSink(world) }
      : { outbox: options.outbox }),
    clock: () => new Date(world.now.getTime()),
  });
  return app as TestApplication;
}

export interface Job {
  readonly workOrderId: string;
  readonly serviceRequestId: string;
  readonly scopeVersionId: string;
  readonly payerUserId: string;
  readonly payeeOrganizationId: string;
  readonly price: Money;
}

/** A work order whose confirmed scope carries `price`, with its payer and payee. */
export function seedJob(world: World, price: Money = usd(12_550n)): Job {
  const job: Job = {
    workOrderId: randomUUID(),
    serviceRequestId: randomUUID(),
    scopeVersionId: randomUUID(),
    payerUserId: randomUUID(),
    payeeOrganizationId: randomUUID(),
    price,
  };
  world.scopes.set(job.workOrderId, {
    workOrderId: job.workOrderId,
    serviceRequestId: job.serviceRequestId,
    assignmentId: job.serviceRequestId,
    workOrderState: 'SCOPE_CONFIRMED',
    workStart: 'NOT_STARTED',
    current: { scopeVersionId: job.scopeVersionId, total: price },
    changePending: false,
  });
  world.parties.set(job.serviceRequestId, {
    serviceRequestId: job.serviceRequestId,
    payerUserId: job.payerUserId,
    payeeOrganizationId: job.payeeOrganizationId,
    assignmentStanding: 'LIVE',
    assignmentEndedAt: null,
  });
  return job;
}

/** A newer approved scope version of the job (an approved scope change). */
export function approveChange(world: World, job: Job, price: Money): string {
  const scopeVersionId = randomUUID();
  world.scopes.set(job.workOrderId, {
    workOrderId: job.workOrderId,
    serviceRequestId: job.serviceRequestId,
    assignmentId: job.serviceRequestId,
    workOrderState: 'IN_PROGRESS',
    workStart: 'STARTED',
    current: { scopeVersionId, total: price },
    changePending: false,
  });
  return scopeVersionId;
}

/**
 * The payer's customer reference at the provider on the payee's account (G-COM-002-1; ADR-0021
 * SC-2 option A), recorded directly, for the suites that start at authorization.
 */
export async function seedProfile(
  tx: Transaction,
  job: { readonly payerUserId: string; readonly payeeOrganizationId: string },
  provider: string,
  reference = `cus_${job.payerUserId.slice(0, 8)}`,
): Promise<unknown> {
  // a customer on the company's account means that there is one, and a first hold needs it active
  await seedPayeeReference(tx, job, provider);
  return customerPaymentProfileRepository.recordProfileReference(tx, {
    payerUserId: job.payerUserId,
    provider,
    payeeOrganizationId: job.payeeOrganizationId,
    providerCustomerReference: reference,
  });
}

/**
 * The payee's account at the provider, recorded once, and an answer of the provider about it just now
 * (G-COM-002-7). `status: null` records no answer: whether the company can be paid is then unknown.
 */
export async function seedPayeeReference(
  tx: Transaction,
  job: { readonly payeeOrganizationId: string },
  provider: string,
  status: PayeeStatusWord | null = 'ACTIVE',
): Promise<string> {
  const known = await payeeReferenceRepository.loadPayeeReference(
    tx,
    job.payeeOrganizationId,
    provider,
  );
  const { id } =
    known ??
    (await payeeReferenceRepository.recordPayeeReference(tx, {
      payeeOrganizationId: job.payeeOrganizationId,
      provider,
      providerPayeeReference: `acct_${job.payeeOrganizationId.slice(0, 12)}`,
      recordedAt: new Date('2026-11-27T09:00:00.000Z'),
    }));
  if (status !== null) {
    await payeeStatusRepository.recordReading(tx, {
      payeeProviderReferenceId: id,
      status,
      askedAt: await payeeStatusRepository.startReading(tx),
    });
  }
  return id;
}

/**
 * An open item about a customer record on a payment, as an older request for one leaves it (`endSpareAsk`,
 * `openHeldItem`): the request has ended, and the payer has another record.
 */
export async function openCustomerItem(
  tx: Transaction,
  payment: { readonly paymentId: string; readonly job: Job },
  provider: string,
  kind:
    | 'CONFIRMATION_REQUIRED'
    | 'PROVIDER_OUTCOME_UNKNOWN'
    | 'PROVIDER_CALL_MISMATCH' = 'CONFIRMATION_REQUIRED',
  ask: 'ENDED' | 'STILL_OPEN' = 'ENDED',
): Promise<string> {
  const { payerUserId, payeeOrganizationId } = payment.job;
  const operationId = randomUUID();
  const at = new Date('2026-11-27T09:00:00.000Z');
  await customerReferenceIntentRepository.recordIntent(tx, {
    operationId,
    payerUserId,
    provider,
    payeeOrganizationId,
    payeeProviderReferenceId: await seedPayeeReference(tx, payment.job, provider, null),
    paymentId: payment.paymentId,
    askedAt: at,
  });
  if (ask === 'ENDED') {
    await customerReferenceIntentRepository.resolveIntent(tx, operationId, 'RECORDED', at);
  }
  const item = await reconciliationRepository.createReconciliationItem(tx, {
    kind,
    paymentId: payment.paymentId,
    difference: usd(0n),
    detectedAt: at,
  });
  await reconciliationRepository.recordItemOperation(tx, item.id, operationId);
  return item.id;
}

/**
 * Leaves every capture without a payout to a person for good (an item that shows a difference is not
 * read again, G-COM-005-9 rule E), so a run of the payout job sees only the test's own captures.
 */
export async function settleOpenCaptures(tx: Transaction): Promise<void> {
  const { rows } = await tx.query<{ payment_id: string }>(
    `SELECT DISTINCT c.payment_id FROM commerce.payment_captures c
      WHERE NOT EXISTS (SELECT 1 FROM commerce.processing_fees f WHERE f.payment_capture_id = c.id)
        AND NOT EXISTS (
          SELECT 1 FROM commerce.reconciliation_items i
           WHERE i.payment_id = c.payment_id AND i.kind = 'PAYOUT_NOT_CREATED'
             AND i.difference_minor <> 0)`,
    [],
  );
  for (const row of rows) {
    await reconciliationRepository.createReconciliationItem(tx, {
      id: randomUUID(),
      kind: 'PAYOUT_NOT_CREATED',
      paymentId: row.payment_id,
      difference: usd(1n),
      detectedAt: new Date(),
    });
  }
}

export const person = (userId: string): { readonly type: 'user'; readonly userId: string } =>
  Object.freeze({ type: 'user', userId });

export const STAFF: string = randomUUID();
export const OTHER_STAFF: string = randomUUID();

/** The follow-up a provider-calling command names; a test fails loudly without one. */
export function followUpOf(result: { readonly followUp?: FollowUp | undefined }): FollowUp {
  if (result.followUp === undefined) throw new Error('the command named no follow-up');
  return result.followUp;
}

/** The colleague who states what `closeAlert` then has confirmed. No test uses this person for anything else. */
export const SETTLER = '5e771e00-0000-4000-8000-0000000000a1';

type CloseInput = Parameters<CommerceApplication['commands']['resolveReconciliationItem']>[1];

/**
 * Closes an item as staff do: one person, or two when it is an alert that money may be in the wrong place. The
 * person given is the one who closes it. When that person had a part in the money, the colleague confirms instead.
 */
export async function closeAlert(
  app: Pick<CommerceApplication, 'commands'>,
  tx: Transaction,
  input: Omit<CloseInput, 'paymentId'> & { readonly paymentId?: unknown },
): Promise<
  Awaited<ReturnType<CommerceApplication['commands']['resolveUnmatchedReconciliationItem']>>
> {
  const { commands } = app;
  try {
    return input.paymentId === undefined
      ? await commands.resolveUnmatchedReconciliationItem(tx, input)
      : await commands.resolveReconciliationItem(tx, { ...input, paymentId: input.paymentId });
  } catch (error) {
    if (!isRefusedFor(error, 'OUTSIDE_NEEDS_TWO')) throw error;
  }
  const { actor, reason, expectedVersion, reconciliationItemId } = input;
  const settler = { type: 'user', userId: SETTLER };
  const of = { reason, expectedVersion, reconciliationItemId };
  const state = async (by: unknown) => {
    const stated = await commands.settleReconciliationItemOutside(tx, {
      ...of,
      actor: by,
      action: 'STATE',
      finding: 'REPORT_WAS_WRONG',
    });
    return stated.data.reconciliation_item.statement?.id;
  };
  const next = (by: unknown, action: string, statementId: unknown) =>
    commands.settleReconciliationItemOutside(tx, { ...of, actor: by, action, statementId });
  const first = await state(settler);
  try {
    await next(actor, 'CONFIRM', first);
  } catch (error) {
    if (!isRefusedFor(error, 'OWN_ACT')) throw error;
    await next(settler, 'WITHDRAW', first);
    await next(settler, 'CONFIRM', await state(actor));
  }
  const closed = await reconciliationRepository.loadReconciliationItem(
    tx,
    reconciliationItemId as string,
  );
  if (closed === undefined) throw new Error('closeAlert: the item vanished');
  return {
    outcome: 'changed',
    aggregateId: closed.id,
    data: {
      reconciliation_item: {
        id: closed.id,
        kind: closed.kind,
        status: closed.status,
        resolved_by_user_id: closed.resolvedByUserId,
        resolved_at: closed.resolvedAt?.toISOString() ?? null,
        version: closed.version,
      },
    },
  };
}

/** The colleague states how the alert ended, and this person confirms it, in one transaction. */
export async function confirmAlertAs(
  app: Pick<CommerceApplication, 'commands'>,
  tx: Transaction,
  actor: unknown,
  item: { readonly id: string; readonly version: number },
): Promise<void> {
  const of = {
    reconciliationItemId: item.id,
    expectedVersion: item.version,
    reason: 'looked at the provider',
  };
  const stated = await app.commands.settleReconciliationItemOutside(tx, {
    ...of,
    actor: { type: 'user', userId: SETTLER },
    action: 'STATE',
    finding: 'REPORT_WAS_WRONG',
  });
  const statementId = stated.data.reconciliation_item.statement?.id;
  await app.commands.settleReconciliationItemOutside(tx, {
    ...of,
    actor,
    action: 'CONFIRM',
    statementId,
  });
}

/** The kinds that an item of a payment can have: the others are about a report or a company, and name no payment. */
export const KINDS_OF_A_PAYMENT: readonly string[] = RECONCILIATION_KINDS.filter(
  (kind) => !/^UNMATCHED_|^PAYEE_NOT_READY$|^UNREADABLE_/.test(kind),
);

/**
 * For each open item of the payment: how many people the page of staff asks for, and how many the server does. Both
 * ways of the server are tried and undone, and it has to accept exactly one of them; when it refuses both for another
 * reason, `server` is that reason.
 */
export async function peopleAskedFor(
  app: Pick<CommerceApplication, 'commands' | 'queries'>,
  inTx: <T>(work: (tx: Transaction) => Promise<T>) => Promise<T>,
  paymentId: string,
): Promise<
  readonly {
    readonly id: string;
    readonly kind: string;
    readonly page: string;
    readonly server: string;
  }[]
> {
  const refusal = async (work: (tx: Transaction) => Promise<unknown>): Promise<string | null> => {
    const undone = new Error('undone');
    try {
      return await inTx(async (tx) => {
        await work(tx);
        throw undone;
      });
    } catch (error) {
      if (error === undone) return null;
      const reason = isAppError(error)
        ? (error.details as { reason?: unknown } | undefined)?.reason
        : undefined;
      if (typeof reason !== 'string') throw error;
      return reason;
    }
  };
  const found = [];
  for (const item of (await app.queries.getPaymentAsStaff(paymentId)).reconciliation_items) {
    if (item.status !== 'OPEN') continue;
    const input = {
      actor: { type: 'user', userId: SETTLER },
      reconciliationItemId: item.id,
      reason: 'looked at it',
      expectedVersion: item.version,
    };
    const alone = await refusal((tx) =>
      app.commands.resolveReconciliationItem(tx, { ...input, paymentId }),
    );
    const stated = await refusal((tx) =>
      app.commands.settleReconciliationItemOutside(tx, {
        ...input,
        action: 'STATE',
        finding: 'REPORT_WAS_WRONG',
      }),
    );
    const server =
      alone === null && stated === 'ONE_PERSON_CLOSES'
        ? 'ONE'
        : alone === 'OUTSIDE_NEEDS_TWO' && stated === null
          ? 'TWO'
          : alone;
    if (server === null || (server === alone && alone !== stated)) {
      throw new Error(`${item.kind}: ${String(alone)} for one person, ${String(stated)} for two`);
    }
    const page = item.outside === undefined ? 'ONE' : 'TWO';
    found.push({ id: item.id, kind: item.kind, page, server });
  }
  return found;
}

/** Ends items that a test only made to be looked at: the list of open items is bounded, and other tests read it. */
export async function putAway(tx: Transaction, itemIds: Iterable<string>, at: Date): Promise<void> {
  for (const id of itemIds) {
    const item = await reconciliationRepository.loadReconciliationItem(tx, id);
    if (item === undefined) throw new Error('putAway: no such item');
    await reconciliationRepository.resolveReconciliationItem(tx, {
      id,
      version: item.version,
      resolvedByUserId: SETTLER,
      resolvedAt: at,
    });
  }
}

const isRefusedFor = (error: unknown, reason: string): boolean =>
  isAppError(error) && (error.details as { reason?: unknown } | undefined)?.reason === reason;

/**
 * Review MINOR-2: the command runtime the composition builds, for the tests that call an
 * application step directly (below the command's own checks).
 */
export function runtimeFor(
  database: Database,
  world: World,
  providers: RegisteredPaymentProviders | undefined,
): CommerceRuntime {
  return Object.freeze({
    payments: paymentRepository,
    operations: operationRepository,
    intents: intentRepository,
    reconciliation: reconciliationRepository,
    providerEvents: providerEventRepository,
    profiles: customerPaymentProfileRepository,
    payeeReferences: payeeReferenceRepository,
    payeeStatuses: payeeStatusRepository,
    unreadableEvents: unreadableEventRepository,
    keptHolds: keptHoldRepository,
    settlements: itemSettlementRepository,
    database,
    providers,
    approvedScope: undefined,
    parties: undefined,
    memberships: undefined,
    staffStanding: undefined,
    policy: undefined,
    workOrderClaims: undefined,
    workRecords: undefined,
    transitions: recordingSink(world),
    logger: createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: createMemorySink(),
    }),
    counter: NOOP_TELEMETRY.counter(COMMERCE_COMMANDS_COUNTER),
    audit: (tx: Transaction, input: AuditEventInput) => recordAuditEvent(tx, input),
    auditedReason: () => Promise.resolve(null),
    clock: () => new Date(world.now.getTime()),
    newId: randomUUID,
  });
}

/**
 * FIX-COM-002 Part 14: the same real database, with `before` run (and committed, by its own
 * connection) between a transaction's reads and its first statement that starts with (or matches) `statement`.
 * It gives a real lost race on every try, without a mocked repository.
 */
export function racedDatabase(
  database: Database,
  statement: string | RegExp,
  before: () => Promise<unknown>,
): Database {
  return Object.freeze({
    ...database,
    transaction: <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
      database.transaction((tx) =>
        work({
          ...tx,
          query: async (sql: string, params?: readonly unknown[]) => {
            const text = sql.trimStart();
            const starts =
              typeof statement === 'string' ? text.startsWith(statement) : statement.test(text);
            if (starts) await before();
            return tx.query(sql, params as never);
          },
        }),
      ),
  });
}

/**
 * G-COM-002-13: the same real database, failing once armed. `STOP`: when the transaction that saves the
 * provider's answer has committed, every later one fails, as if the process had stopped there. `ITEM`:
 * every attempt to open a reconciliation item fails.
 */
export function failingDatabase(database: Database, how: 'STOP' | 'ITEM') {
  let armed = false;
  let stopped = false;
  const failing: Database = Object.freeze({
    ...database,
    transaction: async <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => {
      if (stopped) throw new Error('the process stopped');
      const answer = { saved: false };
      const result = await database.transaction((tx) =>
        work({
          ...tx,
          query: async (sql: string, params?: readonly unknown[]) => {
            if (
              armed &&
              how === 'ITEM' &&
              sql.includes('INSERT INTO commerce.reconciliation_items')
            )
              throw new Error('the database failed');
            if (savesCallAnswer(sql)) answer.saved = true;
            return tx.query(sql, params as never);
          },
        } as Transaction),
      );
      if (armed && how === 'STOP' && answer.saved) stopped = true;
      return result;
    },
  });
  return {
    database: failing,
    arm: () => {
      armed = true;
    },
  };
}

/** The same real database, on which every statement that holds `fragment` fails. */
export const failingReads = (database: Database, fragment: string): Database =>
  Object.freeze({
    ...database,
    transaction: <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
      database.transaction((tx) =>
        work({
          ...tx,
          query: (sql: string, params?: readonly unknown[]) =>
            sql.includes(fragment)
              ? Promise.reject(new Error('the read failed'))
              : tx.query(sql, params as never),
        } as Transaction),
      ),
  });

/** Well past the sweep's margin on the database clock, whatever day the test's own clock shows. */
export const sweepLater = (): Date => new Date(Date.now() + 3_600_000);

/**
 * Turns a kept answer back into one from before the mark existed, or, with `carriedOver` false, only moves
 * the time it was saved; the table itself refuses this.
 */
export async function asCarriedOver(
  tx: Transaction,
  operationId: string,
  saved: 'BEFORE_CLOSING' | 'AFTER_CLOSING',
  carriedOver = true,
): Promise<void> {
  const { rows } = await tx.query<{ readonly updated_at: Date }>(
    `SELECT updated_at FROM commerce.provider_call_intents WHERE operation_id = $1::uuid AND resolution IS NOT NULL
     UNION ALL
     SELECT updated_at FROM commerce.payout_release_intents WHERE operation_id = $1::uuid AND resolution IS NOT NULL`,
    [operationId],
  );
  const closed = rows[0]?.updated_at;
  if (closed === undefined) throw new Error('asCarriedOver: no closed request of this operation');
  await rewriteCallAnswer(
    tx,
    operationId,
    new Date(closed.getTime() + (saved === 'BEFORE_CLOSING' ? -1000 : 1000)),
    carriedOver,
  );
}

/** The same real database; `between` runs right after each transaction that saved a provider's answer. */
export function pausedAfterAnswer(database: Database, between: () => Promise<void>): Database {
  return Object.freeze({
    ...database,
    transaction: async <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => {
      const answer = { saved: false };
      const result = await database.transaction((tx) =>
        work({
          ...tx,
          query: async (sql: string, params?: readonly unknown[]) => {
            if (savesCallAnswer(sql)) answer.saved = true;
            return tx.query(sql, params as never);
          },
        } as Transaction),
      );
      if (answer.saved) await between();
      return result;
    },
  });
}

/** What a call answered: its result, or the code and the closed details of its refusal. */
export const endOf = (call: Promise<{ readonly result: string }>): Promise<unknown> =>
  call.then(
    ({ result }) => result,
    (error: unknown) => {
      const { code, details } = error as { code?: unknown; details?: unknown };
      return { code, details };
    },
  );

/** The two refusals of a person whose colleague has just settled the item (Commerce section 7). */
export const SETTLED_MEANWHILE = {
  code: 'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
  details: { reason: 'RESOLVED' },
};
/** The version is checked first (section 7, the order of a handler): the item they saw has changed. */
export const SEEN_BEFORE = { code: 'VERSION_CONFLICT', details: { current_version: 2 } };

/** When the second of two people acts on one item, from the earliest moment to the latest. */
export type SecondActs =
  | 'while the provider is asked'
  | 'after their own checks, once the first has finished'
  | 'while the first is storing the answer'
  | 'after the first has finished';

/** Where a suite can stop the command: each runs its work once, at the next such moment. */
export interface CommandHooks {
  readonly duringCall: (work: () => Promise<void>) => void;
  readonly afterNextCommit: (work: () => Promise<void>) => void;
  /** Before the transaction that closes the item commits, with its locks still held. */
  readonly beforeClosing: (work: () => Promise<void>) => void;
}

/**
 * Two people send the same request about one item, the second at exactly the named moment, so no order
 * is left to chance. Answers what each was told, the first one first. `isWaiting`: a session of this
 * database waits for a lock.
 */
export async function twoPeople(
  when: SecondActs,
  ask: () => Promise<{ readonly result: string }>,
  hooks: CommandHooks,
  isWaiting: () => Promise<boolean>,
): Promise<readonly [first: unknown, second: unknown]> {
  let other: unknown;
  switch (when) {
    case 'while the provider is asked': {
      hooks.duringCall(async () => {
        other = await endOf(ask());
      });
      return [await endOf(ask()), other];
    }
    case 'after their own checks, once the first has finished': {
      // the outer request is the second person's: it has checked, and then the first one acts
      hooks.afterNextCommit(async () => {
        other = await endOf(ask());
      });
      const second = await endOf(ask());
      return [other, second];
    }
    case 'while the first is storing the answer': {
      const stopped = Promise.withResolvers<undefined>();
      const goOn = Promise.withResolvers<undefined>();
      hooks.beforeClosing(async () => {
        stopped.resolve(undefined);
        await goOn.promise;
      });
      const first = endOf(ask());
      const early = await Promise.race([stopped.promise, first]);
      if (early !== undefined) throw new Error('the first request never stored an answer');
      const second = endOf(ask());
      try {
        const until = Date.now() + 10_000;
        while (!(await isWaiting())) {
          if (Date.now() > until) throw new Error('the second request never waited for the first');
          await new Promise((done) => setTimeout(done, 5));
        }
      } finally {
        goOn.resolve(undefined);
      }
      return [await first, await second];
    }
    case 'after the first has finished':
      return [await endOf(ask()), await endOf(ask())];
  }
}

/**
 * Another staff member saw at the provider that no earlier refund of this payment paid anything: the check
 * a further refund needs (`refund-checks.ts`), as a test of another rule takes it for granted. How a check
 * is made, and when it does not count, is in `refund-checks.integration.test.ts`.
 *
 * The requests are locked before the payment, the order of every command (`keepRefundCheck`): the
 * insert alone locks the payment first, and deadlocks with a command that a test runs beside it.
 */
export async function seenUnpaid(tx: Transaction, paymentId: string): Promise<void> {
  await tx.query(
    `SELECT operation_id FROM commerce.provider_call_intents
      WHERE payment_id = $1 ORDER BY operation_id FOR KEY SHARE`,
    [paymentId],
  );
  await tx.query(
    `INSERT INTO commerce.refund_checks
       (provider_read_id, payment_id, operation_id, read_by_user_id, clear, refunds_shown, started_at,
        started_no)
     SELECT gen_random_uuid(), i.payment_id, i.operation_id, $2, true, 'AS_RECORDED',
            clock_timestamp() + interval '5 milliseconds', nextval('platform.event_order_seq')
       FROM commerce.provider_call_intents i JOIN commerce.refunds r ON r.id = i.refund_id
      WHERE i.payment_id = $1 AND r.status <> 'COMPLETED'`,
    [paymentId, CHECKER],
  );
}
const CHECKER = randomUUID();

/**
 * The state after the database's clock was set back (G-COM-005-39): everything kept about the payment so far has
 * a database time an hour ahead of now. Only the calls and their answers keep theirs, because time windows are measured on
 * them.
 */
export async function clockWasAhead(tx: Transaction, paymentId: string): Promise<void> {
  // many of these rows can never be changed; only a test puts their triggers aside
  await tx.query('SET LOCAL session_replication_role = replica');
  const { rows } = await tx.query<{ readonly name: string; readonly times: string[] }>(
    `SELECT t.table_name AS name, array_agg(t.column_name::text) AS times
       FROM information_schema.columns t
       JOIN information_schema.columns p USING (table_schema, table_name)
      WHERE t.table_schema = 'commerce'
        AND t.column_name IN ('created_at', 'updated_at', 'started_at', 'read_at', 'closed_at')
        AND p.column_name = 'payment_id' GROUP BY t.table_name`,
  );
  const ahead = (times: readonly string[]) =>
    times.map((time) => `${time} = ${time} + interval '1 hour'`).join(', ');
  for (const { name, times } of rows) {
    await tx.query(`UPDATE commerce.${name} SET ${ahead(times)} WHERE payment_id = $1`, [
      paymentId,
    ]);
  }
  const asked = await tx.query<{ readonly operation_id: string }>(
    'SELECT operation_id FROM commerce.provider_call_intents WHERE payment_id = $1',
    [paymentId],
  );
  await postdateTestCallReads(
    tx,
    asked.rows.map((row) => row.operation_id),
  );
  await tx.query('SET LOCAL session_replication_role = DEFAULT');
}

/**
 * Takes the number of its start from the newest check of this payment in each table (G-COM-005-39): so the version
 * before the counter keeps one during a deploy. `operationId`: the newest read of that call instead.
 */
export async function keptByOldVersion(
  tx: Transaction,
  of: { readonly paymentId: string } | { readonly operationId: string },
): Promise<void> {
  await tx.query('SET LOCAL session_replication_role = replica');
  if ('operationId' in of) await forgetTestReadStart(tx, of.operationId);
  else {
    for (const table of ['refund_checks', 'not_taken_reads', 'dispute_checks']) {
      await tx.query(
        `UPDATE commerce.${table} SET started_no = NULL WHERE kept_no =
           (SELECT max(kept_no) FROM commerce.${table} WHERE payment_id = $1)`,
        [of.paymentId],
      );
    }
  }
  await tx.query('SET LOCAL session_replication_role = DEFAULT');
}
