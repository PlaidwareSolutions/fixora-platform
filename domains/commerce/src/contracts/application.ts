/**
 * @fixora/domain-commerce/application - the composition-root entry (FIX-COM-002 Part 1; the
 * FIX-ID-002 D5 `./application` entry, importable only from a deployable under `apps/`,
 * `ARCH_DOMAIN_APPLICATION_IMPORT`). The commands run in the caller's request transaction; the
 * provider-call advance, the queries and the lookups each open their own transactions on the
 * composition's database. The ports are declared by this domain and implemented by the composition
 * root (ADR-0011 S2) on the decision pool. **No payment provider is composed in any deployable**
 * (OD-W6-17, OD-W6-09): without `providers`, every command that would call one refuses with
 * `COMMERCE_PROVIDER_NOT_CONFIGURED` before any write.
 */
import { randomUUID } from 'node:crypto';

import { type AuditEventInput, recordAuditEvent } from '@fixora/platform-audit';
import type { Database, Transaction } from '@fixora/platform-database';
import { NOOP_TELEMETRY, type Logger, type Telemetry } from '@fixora/platform-observability';
import type { RegisteredPaymentProviders } from '@fixora/platform-payments';
import { isRecord } from '@fixora/shared-types';

import {
  type AdvanceOutcome,
  RECONCILIATION_KINDS,
  advancePaymentIntent,
} from '../application/commands/advance.js';
import {
  type AuthorizePaymentInput,
  type CreatePaymentInput,
  type PaymentCommandData,
  type PaymentCommandInput,
  type RefundPaymentInput,
  adjustAuthorizationCommand,
  authorizePaymentCommand,
  capturePaymentCommand,
  createPaymentCommand,
  refundPaymentCommand,
} from '../application/commands/payment-commands.js';
import {
  RECONCILE_ACTIONS,
  type ReconcilePaymentInput,
  reconcilePaymentCommand,
} from '../application/commands/reconcile.js';
import {
  COMMERCE_COMMANDS_COUNTER,
  type CommandResult,
  type CommerceRuntime,
  type FollowUp,
} from '../application/commands/runtime.js';
import {
  type ApprovedScopePort,
  type CommercePolicyPort,
  type OrganizationMembershipPort,
  PENDING_TRANSITION_SINK,
  type PaymentPartiesPort,
  type TransitionSink,
} from '../application/ports/ports.js';
import type {
  PaymentDto,
  PaymentStatusDto,
  RefundDto,
  StaffPaymentDto,
} from '../application/queries/dto.js';
import {
  type PaymentViewer,
  getPayment,
  getPaymentAsStaff,
  getPaymentStatus,
  getRefund,
} from '../application/queries/queries.js';
import { isUuid } from '../domain/value-objects/checks.js';
import { intentRepository } from '../infrastructure/repositories/intent-repository.js';
import { operationRepository } from '../infrastructure/repositories/operation-repository.js';
import { paymentRepository } from '../infrastructure/repositories/payment-repository.js';
import {
  customerPaymentProfileRepository,
  reconciliationRepository,
} from '../infrastructure/repositories/records-repositories.js';

export {
  COMMERCE_PERMISSIONS,
  PAYMENT_AUTHORIZE,
  PAYMENT_CAPTURE,
  PAYMENT_CREATE,
  PAYMENT_READ,
  PAYMENT_RECONCILE,
  PAYMENT_REFUND,
  PAYMENT_STAFF_READ,
  type CommercePermission,
} from '../application/commands/permissions.js';
export { COMMERCE_APPLICATION_ERRORS } from '../domain/errors/commerce-application-errors.js';
export { COMMERCE_ERRORS } from '../domain/errors/commerce-errors.js';
export { COMMERCE_RULE_ERRORS } from '../domain/errors/commerce-rule-errors.js';
export {
  PLATFORM_FEE_POLICY_NAME,
  contextSchema as platformFeeContextSchema,
  platformFeePolicy,
} from '../policies/platform-fee.js';
export {
  REFUND_POLICY_NAME,
  contextSchema as refundContextSchema,
  refundPolicy,
} from '../policies/refund.js';

/** The policies whose decided values Commerce may read through Trust & Risk (the composition's allowlist). */
export const COMMERCE_DECIDED_VALUE_POLICIES: readonly string[] = Object.freeze([
  'commerce.platform-fee',
]);
export { PENDING_TRANSITION_SINK, RECONCILE_ACTIONS, RECONCILIATION_KINDS };
export type {
  ApprovedScopePort,
  ApprovedScopeView,
  CommercePolicyDecision,
  CommercePolicyPort,
  CommercePolicyRequest,
  CommercePolicyValues,
  OrganizationMembershipPort,
  PaymentParties,
  PaymentPartiesPort,
  TransitionSink,
} from '../application/ports/ports.js';
export type {
  AdvanceOutcome,
  AuthorizePaymentInput,
  CommandResult,
  CreatePaymentInput,
  FollowUp,
  PaymentCommandData,
  PaymentCommandInput,
  PaymentDto,
  PaymentStatusDto,
  PaymentViewer,
  ReconcilePaymentInput,
  RefundDto,
  RefundPaymentInput,
  StaffPaymentDto,
};

export interface CommerceApplicationDeps {
  /** The request pool: the advance, the queries and the lookups open their own transactions on it. */
  readonly database: Database;
  readonly logger: Logger;
  readonly telemetry?: Telemetry;
  /**
   * The payment provider's registered ports (`registerPaymentProviders`). Absent in every deployable
   * until a provider is chosen (OD-W6-17); tests compose the scripted fake.
   */
  readonly providers?: RegisteredPaymentProviders;
  /** Service Execution's approved scope, on the decision pool. Absent: commands fail closed. */
  readonly approvedScope?: ApprovedScopePort;
  /** Fulfillment and Supply's payer and payee, on the decision pool. Absent: creation fails closed. */
  readonly parties?: PaymentPartiesPort;
  /** Customer & Identity's memberships, on the decision pool. Absent: confirmation fails closed. */
  readonly memberships?: OrganizationMembershipPort;
  /** Trust & Risk's policy evaluation. Absent: capture and refund are not configured. */
  readonly policy?: CommercePolicyPort;
  /** FIX-COM-004's outbox writer later; the pending sink by default (nothing is published). */
  readonly transitions?: TransitionSink;
  readonly clock?: () => Date;
  readonly newId?: () => string;
}

type Command<I> = (tx: Transaction, input: I) => Promise<CommandResult<PaymentCommandData>>;

export interface CommerceApplication {
  readonly commands: {
    readonly createPayment: Command<CreatePaymentInput>;
    readonly authorizePayment: Command<AuthorizePaymentInput>;
    readonly adjustAuthorization: Command<PaymentCommandInput>;
    readonly capturePayment: Command<PaymentCommandInput>;
    readonly refundPayment: Command<RefundPaymentInput>;
    readonly reconcilePayment: Command<ReconcilePaymentInput>;
  };
  /**
   * The follow-up of a command that asked the provider (plan D-2, D-4): run it once the command's
   * transaction committed, outside any transaction. Idempotent and re-runnable.
   */
  readonly providerCalls: {
    readonly advance: (
      followUp: FollowUp,
      options?: { readonly resolverUserId?: string },
    ) => Promise<AdvanceOutcome>;
  };
  /** Each query runs in its own transaction on the request pool. */
  readonly queries: {
    readonly getPayment: (
      viewer: { readonly kind: 'payer'; readonly userId: string },
      paymentId: string,
    ) => Promise<PaymentDto>;
    readonly getPaymentAsStaff: (paymentId: string) => Promise<StaffPaymentDto>;
    readonly getPaymentStatus: (
      viewer: { readonly kind: 'payer'; readonly userId: string },
      workOrderId: string,
    ) => Promise<PaymentStatusDto>;
    readonly getRefund: (
      viewer: PaymentViewer,
      paymentId: string,
      refundId: string,
    ) => Promise<RefundDto>;
  };
  /** What a route needs BEFORE its transaction opens (ADR-0011 S5); never returned to a client. */
  readonly lookups: {
    /** The work order of a payment; `undefined` when unknown. */
    readonly paymentFacts: (
      paymentId: string,
    ) => Promise<{ readonly workOrderId: string } | undefined>;
  };
  /** The sink in use, so a composition test can pin it. */
  readonly transitionSink: TransitionSink;
}

function createRuntime(deps: CommerceApplicationDeps, sink: TransitionSink): CommerceRuntime {
  const telemetry = deps.telemetry ?? NOOP_TELEMETRY;
  return Object.freeze({
    payments: paymentRepository,
    operations: operationRepository,
    intents: intentRepository,
    reconciliation: reconciliationRepository,
    profiles: customerPaymentProfileRepository,
    database: deps.database,
    providers: deps.providers,
    approvedScope: deps.approvedScope,
    parties: deps.parties,
    memberships: deps.memberships,
    policy: deps.policy,
    transitions: sink,
    logger: deps.logger.child({ domain: 'commerce' }),
    counter: telemetry.counter(COMMERCE_COMMANDS_COUNTER),
    audit: (tx: Transaction, input: AuditEventInput) => recordAuditEvent(tx, input),
    clock: deps.clock ?? (() => new Date()),
    newId: deps.newId ?? randomUUID,
  });
}

export function composeCommerceApplication(deps: CommerceApplicationDeps): CommerceApplication {
  if (!isRecord(deps) || !isRecord(deps.database) || !isRecord(deps.logger)) {
    throw new TypeError('composeCommerceApplication: database and logger are required');
  }
  const sink = deps.transitions ?? PENDING_TRANSITION_SINK;
  const runtime = createRuntime(deps, sink);
  return Object.freeze({
    commands: Object.freeze({
      createPayment: (tx, input) => createPaymentCommand(runtime, tx, input),
      authorizePayment: (tx, input) => authorizePaymentCommand(runtime, tx, input),
      adjustAuthorization: (tx, input) => adjustAuthorizationCommand(runtime, tx, input),
      capturePayment: (tx, input) => capturePaymentCommand(runtime, tx, input),
      refundPayment: (tx, input) => refundPaymentCommand(runtime, tx, input),
      reconcilePayment: (tx, input) => reconcilePaymentCommand(runtime, tx, input),
    } satisfies CommerceApplication['commands']),
    providerCalls: Object.freeze({
      advance: (followUp: FollowUp, options: { readonly resolverUserId?: string } = {}) =>
        advancePaymentIntent(runtime, followUp.operationId, {
          read: followUp.read,
          ...(followUp.paymentMethodReference === undefined
            ? {}
            : { paymentMethodReference: followUp.paymentMethodReference }),
          ...(options.resolverUserId === undefined
            ? {}
            : { resolverUserId: options.resolverUserId }),
        }),
    }),
    queries: Object.freeze({
      getPayment: (viewer: { readonly kind: 'payer'; readonly userId: string }, id: string) =>
        getPayment(runtime, viewer, id),
      getPaymentAsStaff: (id: string) => getPaymentAsStaff(runtime, id),
      getPaymentStatus: (viewer: { readonly kind: 'payer'; readonly userId: string }, id: string) =>
        getPaymentStatus(runtime, viewer, id),
      getRefund: (viewer: PaymentViewer, paymentId: string, refundId: string) =>
        getRefund(runtime, viewer, paymentId, refundId),
    }),
    lookups: Object.freeze({
      paymentFacts: async (paymentId: string) => {
        if (!isUuid(paymentId)) return undefined;
        return deps.database.transaction(async (tx) => {
          const found = await paymentRepository.loadPayment(tx, paymentId);
          return found === undefined
            ? undefined
            : Object.freeze({ workOrderId: found.workOrderId });
        });
      },
    }),
    transitionSink: sink,
  });
}
