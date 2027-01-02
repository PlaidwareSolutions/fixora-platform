import {
  COMMERCE_APPLICATION_ERRORS,
  COMMERCE_ERRORS,
  COMMERCE_RULE_ERRORS,
  type CommerceApplication,
  type CommercePermission,
  type FollowUp,
  PAYMENT_AUTHORIZE,
  PAYMENT_CAPTURE,
  PAYMENT_CREATE,
  PAYMENT_READ,
  PAYMENT_RECONCILE,
  PAYMENT_REFUND,
  PAYMENT_STAFF_READ,
  PAYOUT_EVALUATE,
  PAYEE_ONBOARD,
  type OwnPayeeSetupInput,
  PAYEE_ONBOARD_OWN,
  PAYOUT_RELEASE,
  type PayoutFollowUp,
  type RefusedStaffRequest,
  CONTRACTOR_PAYOUT_REPORT_READ,
  TECHNICIAN_EARNINGS_READ,
} from '@fixora/domain-commerce/application';
import { AUTH_FORBIDDEN } from '@fixora/platform-auth';
import { VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError, type ErrorDefinition, isAppError } from '@fixora/platform-errors';
import type { JsonValue } from '@fixora/shared-types';

import {
  API_PREFIX,
  type ApiRequest,
  type ApiResponse,
  type RouteAccess,
  type RouteDefinition,
  defineRoute,
} from '../http/router.js';
import { staffAccess } from '../http/staff-access.js';

/**
 * The Commerce routes of FIX-COM-002 Part 1 (plan sections 3, D-2, D-14, D-15; ADR-0011 S4, S5;
 * ADR-0019 PC-4). Every route declares `access`, authorised before any transaction opens: homeowner
 * routes on the caller's own user resource (the payer keys are the homeowner role's, never a
 * household role's, ADR-0012 R15; the command narrows each to the request's creator), staff routes with
 * the staff session rules and a sign-in within 15 minutes. Every POST is idempotent (FIX-API-003)
 * and every money command carries `expected_version` (FIX-API-004). The actor is `request.actor`,
 * never a body field; bodies are closed, so no route accepts an amount for a hold or a charge, and
 * no route accepts or returns card data. A command that asks the provider answers `202` and its
 * provider call runs after the commit (`request.afterCommit`), outside any transaction; a replay of
 * the same key answers the stored `202` and calls nothing.
 */
export interface CommerceRoutesOptions {
  readonly application: CommerceApplication;
  /**
   * FIX-TECH-013 (plan D-3), FIX-CON-010: Supply's confirmation that the company a route names exists
   * (the organization the permission is decided in, ADR-0012 R9). Absent: the company resolves to
   * nothing and every caller is refused.
   */
  readonly contractorExists?: (contractorId: string) => Promise<boolean>;
  /**
   * FIX-COM-005 box 4: whether the person who proposed to charge a kept hold may confirm it too (founder
   * round 25 item 3: outside Production only). The bootstrap answers it from `APP_ENV`, never a request.
   * Absent: a second person is always needed.
   */
  readonly onePersonMayDecide?: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const byCode = new Map(
  [...COMMERCE_ERRORS, ...COMMERCE_RULE_ERRORS, ...COMMERCE_APPLICATION_ERRORS].map(
    (definition) => [definition.code, definition],
  ),
);
function error(code: string): ErrorDefinition {
  const definition = byCode.get(code);
  if (definition === undefined) throw new TypeError(`commerceRoutes: no error ${code}`);
  return definition;
}
const REQUEST_INVALID = error('COMMERCE_REQUEST_INVALID');
const NOT_PERMITTED = error('COMMERCE_ACTOR_NOT_PERMITTED');
const PORT = error('COMMERCE_PORT_UNAVAILABLE');

/** What every payment command can answer (COMMERCE_ACTOR_NOT_PERMITTED leaves as AUTH_FORBIDDEN). */
const COMMAND_ERRORS: readonly ErrorDefinition[] = Object.freeze([
  REQUEST_INVALID,
  PORT,
  VERSION_CONFLICT,
  error('COMMERCE_IDEMPOTENCY_MISMATCH'),
  error('COMMERCE_PROVIDER_NOT_CONFIGURED'),
  error('COMMERCE_APPROVED_PRICE_UNAVAILABLE'),
  error('COMMERCE_INVALID_STATE_TRANSITION'),
  error('COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE'),
  error('COMMERCE_PRECONDITION_NOT_MET'),
  error('COMMERCE_AMOUNT_NOT_ALLOWED'),
  error('COMMERCE_WRITE_CONFLICT'),
  error('COMMERCE_WRITE_REJECTED'),
]);
const POLICY_ERRORS: readonly ErrorDefinition[] = Object.freeze([
  error('COMMERCE_POLICY_NOT_CONFIGURED'),
]);
const READ_ERRORS: readonly ErrorDefinition[] = Object.freeze([REQUEST_INVALID, PORT]);

function requestInvalid(
  fields: readonly string[],
  unknownFields: readonly string[] = [],
): AppError {
  return new AppError(REQUEST_INVALID, { details: { fields: [...fields] }, unknownFields });
}

function pathId(request: ApiRequest, param: string, field: string): string {
  const value = request.params[param];
  if (value === undefined || !UUID.test(value)) throw requestInvalid([field]);
  return value;
}

function actingUser(request: ApiRequest): { readonly type: 'user'; readonly userId: string } {
  const actor = request.actor;
  if (actor?.kind !== 'user')
    throw new Error('a commerce route was reached without a registered actor');
  return Object.freeze({ type: 'user', userId: actor.id });
}

function transactionOf(request: ApiRequest) {
  if (request.transaction === undefined) {
    throw new Error('a commerce command was reached without its request transaction');
  }
  return request.transaction;
}

/** A closed body: absent or `{}` is empty; any other shape or an unknown key is refused. */
function readBody(body: unknown, allowed: readonly string[]): Readonly<Record<string, unknown>> {
  if (body === undefined || body === null) return Object.freeze({});
  if (typeof body !== 'object' || Array.isArray(body)) throw requestInvalid(['body']);
  const record = body as Record<string, unknown>;
  const unknown = Object.keys(record).filter((field) => !allowed.includes(field));
  if (unknown.length > 0) throw requestInvalid(unknown, unknown);
  return record;
}

/** What the path of a staff request is about, and the other ids in it (G-COM-005-10). */
function namedBy({ params }: ApiRequest): Pick<RefusedStaffRequest, 'on' | 'names'> {
  const { paymentId, payoutId, organizationId, reconciliationItemId, refundId, recordId } = params;
  const on = (
    [
      ['payment', paymentId],
      ['payout', payoutId],
      ['payee', organizationId],
      ['reconciliation-item', reconciliationItemId],
    ] as const
  ).find(([, id]) => id !== undefined);
  if (on?.[1] === undefined) throw new Error('a staff route of commerce names nothing it is about');
  const names = {
    ...(refundId === undefined ? {} : { refund_id: refundId }),
    ...(recordId === undefined ? {} : { record_id: recordId }),
    ...(reconciliationItemId === undefined || on[0] === 'reconciliation-item'
      ? {}
      : { reconciliation_item_id: reconciliationItemId }),
  };
  return { on: { type: on[0], id: on[1] }, names };
}

const ok = (data: unknown): ApiResponse => ({ status: 200, data: data as JsonValue });
const created = (data: unknown): ApiResponse => ({ status: 201, data: data as JsonValue });
const accepted = (data: unknown): ApiResponse => ({ status: 202, data: data as JsonValue });

export function commerceRoutes(options: CommerceRoutesOptions | undefined): RouteDefinition[] {
  if (options === undefined) return [];
  const { application, contractorExists } = options;
  const onePersonAllowed = options.onePersonMayDecide === true;
  const {
    commands,
    queries,
    providerCalls,
    payoutCalls,
    captureChecks,
    disputeChecks,
    paymentEntry,
    payeeOnboarding,
    customerRecords,
    payeeAccounts,
    payeeStatus,
    staffRefusals,
  } = application;

  function route(input: {
    readonly method: 'GET' | 'POST';
    readonly path: string;
    readonly operationId: string;
    readonly permission: CommercePermission;
    /** Who the route is for: the resource the permission is checked on. */
    readonly audience: 'payer' | 'staff' | 'technician-contractor' | 'contractor';
    readonly versioned?: boolean;
    readonly recent?: boolean;
    readonly errors: readonly ErrorDefinition[];
    readonly handle: (request: ApiRequest) => Promise<ApiResponse>;
    /** Review M1: a provider command re-runs its idempotent advance on a replayed key. */
    readonly replay?: 'advance' | 'read' | 'payout' | 'payout-read' | 'capture-check';
    /**
     * G-COM-002-1 (plan D-2): a POST whose command calls the provider itself, outside any
     * transaction, so the pipeline opens none and keeps no idempotency record (the command is safe
     * to repeat on its own terms).
     */
    readonly transactional?: false;
    /** G-COM-002-7: what the provider is asked about the company before the command's transaction. */
    readonly asks?: 'first-hold' | 'payout';
  }): RouteDefinition {
    const declared: RouteAccess = Object.freeze({
      permission: input.permission.permission,
      ...(input.audience === 'payer' ? { resource: self } : {}),
      // FIX-TECH-013 (ADR-0014 note of 2026-11-09): a technician.self.* key carries the 12-hour
      // technician session age, as the Supply self routes derive it
      ...(input.audience === 'technician-contractor'
        ? { organization: companyOfPath, sessionAge: 'technician' as const }
        : {}),
      // FIX-CON-010 (plan D-3): the company the path names, with the ordinary partner session rules
      ...(input.audience === 'contractor' ? { organization: companyOfPath } : {}),
      ...(input.recent === true ? { recentAuthentication: true } : {}),
    });
    return defineRoute({
      method: input.method,
      path: `${API_PREFIX}${input.path}`,
      operationId: input.operationId,
      auth: 'authenticated',
      ...(input.method === 'POST' && input.transactional === false
        ? {
            body: 'json' as const,
            ...(input.versioned === true ? { concurrency: 'expected-version' as const } : {}),
          }
        : input.method === 'POST'
          ? {
              body: 'json' as const,
              idempotency: 'required' as const,
              serializationRetries: 2,
              ...(input.versioned === true ? { concurrency: 'expected-version' as const } : {}),
            }
          : {}),
      access:
        input.audience === 'staff'
          ? staffAccess(declared, { powerAction: input.method === 'POST' })
          : declared,
      errors: input.errors,
      ...(input.replay === undefined
        ? {}
        : {
            afterReplay: (request: ApiRequest, data: JsonValue) =>
              input.replay === 'payout'
                ? advancePayoutOnReplay(data)
                : input.replay === 'payout-read'
                  ? readPayoutOnReplay(request, data)
                  : input.replay === 'capture-check'
                    ? checkCaptureOnReplay(request, data)
                    : advanceOnReplay(request, data, input.replay === 'read'),
          }),
      ...(input.asks === undefined
        ? {}
        : { beforeTransaction: input.asks === 'payout' ? askBeforePayout : askBeforeFirstHold }),
      // G-COM-005-10: every staff route that changes something, so that no two-person rule is forgotten
      ...(input.audience === 'staff' && input.method === 'POST'
        ? {
            afterRefusal: (request: ApiRequest, failure: unknown) =>
              staffRefusals.record({
                actor: actingUser(request),
                request: input.operationId,
                ...namedBy(request),
                failure,
              }),
          }
        : {}),
      handle: async (request) => {
        try {
          return await input.handle(request);
        } catch (failure) {
          // the FIX-SVC-002 review m1 rule: a command's non-participant refusal answers EXACTLY like
          // the Authorizer's deny, so a household member who is not the payer learns nothing more
          if (isAppError(failure) && failure.code === NOT_PERMITTED.code) {
            throw new AppError(AUTH_FORBIDDEN);
          }
          throw failure;
        }
      },
    });
  }

  /** G-COM-002-7: the stored answer decides in the command; without a provider nobody is asked. */
  async function askBeforeFirstHold(request: ApiRequest): Promise<void> {
    await payeeStatus.askBeforeFirstHold({
      actor: actingUser(request),
      paymentId: pathId(request, 'paymentId', 'payment_id'),
      cancellation: request.signal,
    });
  }
  async function askBeforePayout(request: ApiRequest): Promise<void> {
    await payeeStatus.askBeforePayout({
      payoutId: pathId(request, 'payoutId', 'payout_id'),
      cancellation: request.signal,
    });
  }

  /**
   * The caller's own user resource (as the identity self-service and notification routes declare
   * it): the homeowner keys are the `homeowner` role's, never a household role's (ADR-0012 R15), and
   * the command narrows each to the payer, the request's creator (OD-W6-18 option A).
   */
  function self(request: ApiRequest): { type: string; id: string } | undefined {
    return request.actor?.kind === 'user' ? { type: 'user', id: request.actor.id } : undefined;
  }

  /**
   * FIX-TECH-013 (plan D-3): the company the path names, when Supply confirms it exists; an unknown
   * company (or no Supply composed) is the organization of nobody, so the Authorizer denies (403).
   */
  async function companyOfPath(request: ApiRequest): Promise<string | undefined> {
    const id = pathId(request, 'contractorId', 'contractor_id');
    if (contractorExists === undefined) return undefined;
    return (await contractorExists(id)) ? id : undefined;
  }

  /** ADR-0019 PC-4: the provider call runs once the ask committed, outside any transaction. */
  /**
   * Review M1: a replayed key answers the stored 202 and runs no handler, so an intent whose first
   * attempt committed but never reached its after-commit step (a request deadline, a stop) would be
   * stranded. The replay names the intent in its stored `data.request`, and its body is the first
   * attempt's (the key's fingerprint holds it), so `AuthorizePayment`'s method reference is in memory
   * again; the advance is idempotent through the call record, so a replay after a completed advance
   * calls nothing.
   */
  async function advanceOnReplay(
    request: ApiRequest,
    data: JsonValue,
    read: boolean,
  ): Promise<void> {
    const stored = data as { readonly request?: { readonly operation_id?: unknown } } | null;
    const operationId = stored?.request?.operation_id;
    if (typeof operationId !== 'string' || !UUID.test(operationId)) return;
    const body = request.body as { readonly payment_method_reference?: unknown } | null | undefined;
    const reference = body?.payment_method_reference;
    await providerCalls.advance(
      Object.freeze({
        operationId,
        read,
        ...(typeof reference === 'string' ? { paymentMethodReference: reference } : {}),
      }),
      // review round 2, A: a replayed command never re-sends a call the provider did not take; a
      // replayed READ is the person's own READ and keeps its re-send (plan D-4)
      read ? { resolverUserId: actingUser(request).userId } : { noResend: true },
    );
  }

  function afterCommit(request: ApiRequest, followUp: FollowUp | undefined): void {
    if (followUp === undefined) return;
    if (request.afterCommit === undefined) {
      throw new Error('a commerce command that asks the provider was reached without afterCommit');
    }
    const resolverUserId = followUp.read ? actingUser(request).userId : undefined;
    request.afterCommit(async () => {
      await providerCalls.advance(followUp, resolverUserId === undefined ? {} : { resolverUserId });
    });
  }

  /**
   * FIX-COM-002 Part 3 (P3-D7; ADR-0019 PC-4): a release's `createPayout` call runs once the ask
   * committed, outside any transaction. A replayed key re-runs the idempotent advance and never
   * re-sends a call the provider did not take (review round 2, A).
   */
  function afterPayoutCommit(request: ApiRequest, followUp: PayoutFollowUp | undefined): void {
    if (followUp === undefined) return;
    if (request.afterCommit === undefined) {
      throw new Error('a payout release was reached without afterCommit');
    }
    // Part 8: a READ's advance sends nothing and writes under the person who asked
    const resolverUserId = followUp.read === true ? actingUser(request).userId : undefined;
    request.afterCommit(async () => {
      await (resolverUserId === undefined
        ? payoutCalls.advance(followUp)
        : payoutCalls.advance(followUp, { resolverUserId }));
    });
  }

  /** A replayed READ is the person's own READ again: nothing is sent, the call is read (Part 8). */
  async function readPayoutOnReplay(request: ApiRequest, data: JsonValue): Promise<void> {
    const stored = data as { readonly request?: { readonly operation_id?: unknown } } | null;
    const operationId = stored?.request?.operation_id;
    if (typeof operationId !== 'string' || !UUID.test(operationId)) return;
    await payoutCalls.advance(Object.freeze({ operationId, read: true }), {
      resolverUserId: actingUser(request).userId,
    });
  }

  /** G-COM-005-9: a replayed check reads again, under the same person; a settled one reads nothing. */
  async function checkCaptureOnReplay(request: ApiRequest, data: JsonValue): Promise<void> {
    const stored = data as { readonly request?: { readonly payment_capture_id?: unknown } } | null;
    const paymentCaptureId = stored?.request?.payment_capture_id;
    if (typeof paymentCaptureId !== 'string' || !UUID.test(paymentCaptureId)) return;
    const paymentId = pathId(request, 'paymentId', 'payment_id');
    await captureChecks.run({ paymentId, paymentCaptureId }, actingUser(request).userId);
  }

  async function advancePayoutOnReplay(data: JsonValue): Promise<void> {
    const stored = data as { readonly request?: { readonly operation_id?: unknown } } | null;
    const operationId = stored?.request?.operation_id;
    if (typeof operationId !== 'string' || !UUID.test(operationId)) return;
    await payoutCalls.advance(Object.freeze({ operationId }), { noResend: true });
  }

  const onPayout = (request: ApiRequest) => ({
    actor: actingUser(request),
    payoutId: pathId(request, 'payoutId', 'payout_id'),
    ...(request.expectedVersion === undefined ? {} : { expectedVersion: request.expectedVersion }),
  });

  const onPayment = (request: ApiRequest) => ({
    actor: actingUser(request),
    paymentId: pathId(request, 'paymentId', 'payment_id'),
    ...(request.expectedVersion === undefined ? {} : { expectedVersion: request.expectedVersion }),
  });

  /** What the person saw when they asked for a hold (G-COM-005-33): never left out. */
  const seenScope = (body: Readonly<Record<string, unknown>>): unknown => {
    if (body.scope_version_id === undefined) throw requestInvalid(['scope_version_id']);
    return body.scope_version_id;
  };

  /** The body and the item of a recovery (G-COM-002-9). */
  const recovery = (request: ApiRequest) => {
    const body = readBody(request.body, [
      'expected_version',
      'action',
      'reason',
      'provider_created_at',
    ]);
    return {
      reconciliationItemId: pathId(request, 'reconciliationItemId', 'reconciliation_item_id'),
      expectedVersion: request.expectedVersion,
      action: body.action,
      reason: body.reason,
      providerCreatedAt: body.provider_created_at,
      cancellation: request.signal,
    };
  };

  return [
    // ---- technician (FIX-TECH-013: own completed jobs' payout status; never an amount) ----------
    route({
      method: 'GET',
      path: '/technician/contractors/:contractorId/earnings',
      operationId: 'getMyEarnings',
      permission: TECHNICIAN_EARNINGS_READ,
      audience: 'technician-contractor',
      errors: READ_ERRORS,
      handle: async (request) =>
        ok(
          await queries.getTechnicianEarnings(
            { userId: actingUser(request).userId },
            pathId(request, 'contractorId', 'contractor_id'),
          ),
        ),
    }),
    // ---- contractor (FIX-CON-010: the company's own payouts, amounts and statuses) ---------------
    // Version 1 is retired in place for `listContractorPayoutsV2`: its contract has the amounts that the
    // homeowner of an unfinished job was charged and got back, which a company does not see (OD-W6-20 option
    // A). So its list of those jobs is always empty; everything else is answered as before
    ...[false, true].map((v2) =>
      route({
        method: 'GET',
        path: `/contractors/:contractorId/payouts${v2 ? '/v2' : ''}`,
        operationId: v2 ? 'listContractorPayoutsV2' : 'listContractorPayouts',
        permission: CONTRACTOR_PAYOUT_REPORT_READ,
        audience: 'contractor',
        errors: READ_ERRORS,
        handle: async (request) => {
          const report = await queries.getContractorPayouts(
            pathId(request, 'contractorId', 'contractor_id'),
          );
          return ok(v2 ? report : { ...report, unfinished_jobs: [] });
        },
      }),
    ),
    route({
      // FIX-CON-013: how far the company's own payment setup is. The staff read refuses the company's members
      // and says more than a company is told. It asks no provider and never names the account
      method: 'GET',
      path: '/contractors/:contractorId/payment-setup',
      operationId: 'getOwnPayeeSetup',
      permission: CONTRACTOR_PAYOUT_REPORT_READ,
      audience: 'contractor',
      errors: READ_ERRORS,
      handle: async (request) =>
        ok(await payeeOnboarding.readOwn(pathId(request, 'contractorId', 'contractor_id'))),
    }),
    // FIX-CON-013 Part 2: the company's administrator starts that setup, or gets another address for it. As the
    // staff routes: no request transaction, and no idempotency record, which would keep the address
    ...(
      [
        [
          'startOwnPayeeSetup',
          '',
          (input: OwnPayeeSetupInput) => payeeOnboarding.startOwn(input),
          ['COMMERCE_PAYEE_ALREADY_ONBOARDED', 'COMMERCE_PAYEE_ONBOARDING_UNAVAILABLE'],
        ],
        [
          'renewOwnPayeeSetupAddress',
          '/address',
          (input: OwnPayeeSetupInput) => payeeOnboarding.renewOwnAddress(input),
          [
            'COMMERCE_PAYEE_NOT_ONBOARDED',
            'COMMERCE_PAYEE_SETUP_FINISHED',
            'COMMERCE_PAYEE_SETUP_ADDRESS_UNAVAILABLE',
          ],
        ],
      ] as const
    ).map(([operationId, path, command, refusals]) =>
      route({
        method: 'POST',
        path: `/contractors/:contractorId/payment-setup${path}`,
        operationId,
        permission: PAYEE_ONBOARD_OWN,
        audience: 'contractor',
        transactional: false,
        recent: true,
        errors: [
          REQUEST_INVALID,
          PORT,
          error('COMMERCE_PROVIDER_NOT_CONFIGURED'),
          error('COMMERCE_PAYEE_NOT_FOUND'),
          error('COMMERCE_PAYEE_SETUP_BEING_PREPARED'),
          error('COMMERCE_PAYEE_SETUP_ADDRESS_REFUSED'),
          ...refusals.map(error),
          error('COMMERCE_PRECONDITION_NOT_MET'),
          error('COMMERCE_WRITE_CONFLICT'),
          error('COMMERCE_WRITE_REJECTED'),
        ],
        handle: async (request) => {
          readBody(request.body, []);
          return created(
            await command({
              actor: actingUser(request),
              contractorId: pathId(request, 'contractorId', 'contractor_id'),
              cancellation: request.signal,
            }),
          );
        },
      }),
    ),
    // ---- homeowner (the payer only; OD-W6-18 option A) ----------------------------------------
    route({
      method: 'POST',
      path: '/work-orders/:workOrderId/payments',
      operationId: 'createPayment',
      permission: PAYMENT_CREATE,
      audience: 'payer',
      errors: [
        ...COMMAND_ERRORS,
        error('COMMERCE_PARTIES_UNAVAILABLE'),
        error('COMMERCE_LIVE_PAYMENT_EXISTS'),
      ],
      handle: async (request) => {
        readBody(request.body, []);
        const result = await commands.createPayment(transactionOf(request), {
          actor: actingUser(request),
          workOrderId: pathId(request, 'workOrderId', 'work_order_id'),
        });
        return created(result.data);
      },
    }),
    route({
      method: 'GET',
      path: '/work-orders/:workOrderId/payment-status',
      operationId: 'getPaymentStatus',
      permission: PAYMENT_READ,
      audience: 'payer',
      errors: READ_ERRORS,
      handle: async (request) =>
        ok(
          await queries.getPaymentStatus(
            { kind: 'payer', userId: actingUser(request).userId },
            pathId(request, 'workOrderId', 'work_order_id'),
          ),
        ),
    }),
    route({
      method: 'GET',
      path: '/payments/:paymentId',
      operationId: 'getPayment',
      permission: PAYMENT_READ,
      audience: 'payer',
      errors: READ_ERRORS,
      handle: async (request) =>
        ok(
          await queries.getPayment(
            { kind: 'payer', userId: actingUser(request).userId },
            pathId(request, 'paymentId', 'payment_id'),
          ),
        ),
    }),
    route({
      method: 'GET',
      path: '/payments/:paymentId/refunds/:refundId',
      operationId: 'getRefund',
      permission: PAYMENT_READ,
      audience: 'payer',
      errors: [...READ_ERRORS, error('COMMERCE_REFUND_NOT_FOUND')],
      handle: async (request) =>
        ok(
          await queries.getRefund(
            { kind: 'payer', userId: actingUser(request).userId },
            pathId(request, 'paymentId', 'payment_id'),
            pathId(request, 'refundId', 'refund_id'),
          ),
        ),
    }),
    route({
      method: 'POST',
      path: '/payments/:paymentId/payment-entry',
      operationId: 'preparePaymentEntry',
      // G-COM-002-1 (plan D-6): card entry serves the authorization: the same key, the payer only
      permission: PAYMENT_AUTHORIZE,
      audience: 'payer',
      recent: true,
      transactional: false,
      errors: [
        REQUEST_INVALID,
        PORT,
        error('COMMERCE_PROVIDER_NOT_CONFIGURED'),
        error('COMMERCE_PAYMENT_METHOD_NOT_READY'),
        error('COMMERCE_OPERATION_NOT_ALLOWED_IN_STATE'),
        error('COMMERCE_APPROVED_PRICE_UNAVAILABLE'),
        // another card for a new hold: the refusals of `adjustAuthorization` (ADR-0023 RH-11)
        error('COMMERCE_PRECONDITION_NOT_MET'),
        error('COMMERCE_AMOUNT_NOT_ALLOWED'),
        error('COMMERCE_PARTIES_UNAVAILABLE'),
        error('COMMERCE_PAYEE_NOT_READY'),
        error('COMMERCE_PAYMENT_ENTRY_UNAVAILABLE'),
        error('COMMERCE_PAYMENT_ENTRY_HELD'),
        error('COMMERCE_WRITE_CONFLICT'),
        error('COMMERCE_WRITE_REJECTED'),
      ],
      handle: async (request) => {
        // nothing to send: the server reads the payment, its payer and its payee (plan D-11)
        readBody(request.body, []);
        return created(
          await paymentEntry.prepare({
            actor: actingUser(request),
            paymentId: pathId(request, 'paymentId', 'payment_id'),
            cancellation: request.signal,
          }),
        );
      },
    }),
    route({
      method: 'POST',
      path: '/payments/:paymentId/authorize',
      operationId: 'authorizePayment',
      replay: 'advance',
      permission: PAYMENT_AUTHORIZE,
      audience: 'payer',
      versioned: true,
      recent: true,
      errors: [...COMMAND_ERRORS, error('COMMERCE_PAYMENT_METHOD_NOT_READY')],
      handle: async (request) => {
        const body = readBody(request.body, ['expected_version', 'payment_method_reference']);
        // retired in place (G-COM-005-33): this body cannot say what the person saw, so the command refuses it
        const result = await commands.authorizePayment(transactionOf(request), {
          ...onPayment(request),
          scopeVersionId: null,
          paymentMethodReference: body.payment_method_reference,
        });
        return accepted(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/payments/:paymentId/authorize/v2',
      operationId: 'authorizePaymentV2',
      asks: 'first-hold',
      replay: 'advance',
      permission: PAYMENT_AUTHORIZE,
      audience: 'payer',
      versioned: true,
      recent: true,
      errors: [
        ...COMMAND_ERRORS,
        error('COMMERCE_PAYMENT_METHOD_NOT_READY'),
        error('COMMERCE_PAYEE_NOT_READY'),
      ],
      handle: async (request) => {
        // no amount: the hold is the approved price the server reads (plan D-7)
        const body = readBody(request.body, [
          'expected_version',
          'scope_version_id',
          'payment_method_reference',
        ]);
        const result = await commands.authorizePayment(transactionOf(request), {
          ...onPayment(request),
          scopeVersionId: seenScope(body),
          paymentMethodReference: body.payment_method_reference,
        });
        afterCommit(request, result.followUp);
        return accepted(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/payments/:paymentId/adjust-authorization',
      operationId: 'adjustAuthorization',
      replay: 'advance',
      permission: PAYMENT_AUTHORIZE,
      audience: 'payer',
      versioned: true,
      recent: true,
      errors: COMMAND_ERRORS,
      handle: async (request) => {
        readBody(request.body, ['expected_version']);
        // retired in place (G-COM-005-33), as authorizePayment
        const result = await commands.adjustAuthorization(transactionOf(request), {
          ...onPayment(request),
          scopeVersionId: null,
        });
        return accepted(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/payments/:paymentId/adjust-authorization/v2',
      operationId: 'adjustAuthorizationV2',
      // only the same total asks, once the hold ran out (G-COM-002-7); a raise or a higher total asks nothing
      asks: 'first-hold',
      replay: 'advance',
      permission: PAYMENT_AUTHORIZE,
      audience: 'payer',
      versioned: true,
      recent: true,
      errors: [...COMMAND_ERRORS, error('COMMERCE_PAYEE_NOT_READY')],
      handle: async (request) => {
        // no amount, as above. The reference is there only when the payer entered another card (RH-11)
        const body = readBody(request.body, [
          'expected_version',
          'scope_version_id',
          'payment_method_reference',
        ]);
        const result = await commands.adjustAuthorization(transactionOf(request), {
          ...onPayment(request),
          scopeVersionId: seenScope(body),
          ...(body.payment_method_reference === undefined
            ? {}
            : { paymentMethodReference: body.payment_method_reference }),
        });
        afterCommit(request, result.followUp);
        return accepted(result.data);
      },
    }),

    // ---- staff (the audited fallback; OD-W6-03 option D, OD-W6-06, OD-W6-08 option A) ---------
    route({
      method: 'POST',
      // under /manage, where every staff route lives (staff-routes.test); the API specification's
      // section 3 path is an illustration of the resource principle (plan D-15)
      path: '/manage/payments/:paymentId/capture',
      operationId: 'capturePayment',
      replay: 'advance',
      permission: PAYMENT_CAPTURE,
      audience: 'staff',
      versioned: true,
      errors: [...COMMAND_ERRORS, ...POLICY_ERRORS, error('COMMERCE_PAYMENT_NOT_FOUND')],
      handle: async (request) => {
        // no amount: exactly the held approved price (OD-COM-001-01)
        readBody(request.body, ['expected_version']);
        // retired in place (G-COM-005-1): this body has no reason, so the command refuses it
        const result = await commands.capturePayment(transactionOf(request), {
          ...onPayment(request),
          reason: undefined,
        });
        afterCommit(request, result.followUp);
        return accepted(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/manage/payments/:paymentId/capture/v2',
      operationId: 'capturePaymentV2',
      replay: 'advance',
      permission: PAYMENT_CAPTURE,
      audience: 'staff',
      versioned: true,
      errors: [...COMMAND_ERRORS, ...POLICY_ERRORS, error('COMMERCE_PAYMENT_NOT_FOUND')],
      handle: async (request) => {
        // no amount: exactly the held approved price (OD-COM-001-01)
        const body = readBody(request.body, ['expected_version', 'reason']);
        const result = await commands.capturePayment(transactionOf(request), {
          ...onPayment(request),
          reason: body.reason,
        });
        afterCommit(request, result.followUp);
        return accepted(result.data);
      },
    }),
    route({
      // FIX-COM-005 (owner's answer of 2026-12-24, OD-COM-003-03): a staff member asks again for a
      // charge the provider declined; nothing tries again on its own
      method: 'POST',
      path: '/manage/payments/:paymentId/capture/retry',
      operationId: 'retryDeclinedCapture',
      replay: 'advance',
      permission: PAYMENT_CAPTURE,
      audience: 'staff',
      versioned: true,
      errors: [...COMMAND_ERRORS, ...POLICY_ERRORS, error('COMMERCE_PAYMENT_NOT_FOUND')],
      handle: async (request) => {
        const body = readBody(request.body, ['expected_version', 'reason']);
        const result = await commands.retryDeclinedCapture(transactionOf(request), {
          ...onPayment(request),
          reason: body.reason,
        });
        afterCommit(request, result.followUp);
        return accepted(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/manage/payments/:paymentId/refunds',
      operationId: 'refundPayment',
      replay: 'advance',
      permission: PAYMENT_REFUND,
      audience: 'staff',
      versioned: true,
      errors: [...COMMAND_ERRORS, ...POLICY_ERRORS, error('COMMERCE_PAYMENT_NOT_FOUND')],
      handle: async (request) => {
        const body = readBody(request.body, ['expected_version', 'amount', 'reason']);
        const result = await commands.refundPayment(transactionOf(request), {
          ...onPayment(request),
          amount: body.amount,
          reason: body.reason,
        });
        afterCommit(request, result.followUp);
        return accepted(result.data);
      },
    }),
    route({
      // FIX-COM-005 (OD-COM-003-03): a staff member sends again a refund the provider declined;
      // nothing sends one again on its own
      method: 'POST',
      path: '/manage/payments/:paymentId/refunds/:refundId/retry',
      operationId: 'retryDeclinedRefund',
      replay: 'advance',
      permission: PAYMENT_REFUND,
      audience: 'staff',
      versioned: true,
      errors: [
        ...COMMAND_ERRORS,
        ...POLICY_ERRORS,
        error('COMMERCE_PAYMENT_NOT_FOUND'),
        error('COMMERCE_REFUND_NOT_FOUND'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, ['expected_version', 'reason']);
        const result = await commands.retryDeclinedRefund(transactionOf(request), {
          ...onPayment(request),
          refundId: request.params.refundId,
          reason: body.reason,
        });
        afterCommit(request, result.followUp);
        return accepted(result.data);
      },
    }),
    route({
      // G-COM-005-13: a staff member withdraws a refund that was never sent; the provider is not asked
      method: 'POST',
      path: '/manage/payments/:paymentId/refunds/:refundId/withdraw',
      operationId: 'withdrawUnsentRefund',
      permission: PAYMENT_REFUND,
      audience: 'staff',
      versioned: true,
      errors: [
        ...COMMAND_ERRORS,
        error('COMMERCE_PAYMENT_NOT_FOUND'),
        error('COMMERCE_REFUND_NOT_FOUND'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, ['expected_version', 'reason']);
        const result = await commands.withdrawUnsentRefund(transactionOf(request), {
          ...onPayment(request),
          refundId: request.params.refundId,
          reason: body.reason,
        });
        return ok(result.data);
      },
    }),
    route({
      // G-COM-005-40: money of a refund that the provider did not pay out was given back another way; Fixora
      // sends nothing. One staff member writes it down, another one confirms it
      method: 'POST',
      path: '/manage/payments/:paymentId/refunds/:refundId/outside-records',
      operationId: 'proposeRefundOutside',
      permission: PAYMENT_REFUND,
      audience: 'staff',
      versioned: true,
      errors: [
        ...COMMAND_ERRORS,
        ...POLICY_ERRORS,
        error('COMMERCE_PAYMENT_NOT_FOUND'),
        error('COMMERCE_REFUND_NOT_FOUND'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, [
          'expected_version',
          'amount',
          'given_back_on',
          'reference',
          'reason',
        ]);
        const result = await commands.proposeRefundOutside(transactionOf(request), {
          ...onPayment(request),
          refundId: request.params.refundId,
          amount: body.amount,
          givenBackOn: body.given_back_on,
          reference: body.reference,
          reason: body.reason,
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/manage/payments/:paymentId/refunds/:refundId/outside-records/:recordId/confirm',
      operationId: 'confirmRefundOutside',
      permission: PAYMENT_REFUND,
      audience: 'staff',
      versioned: true,
      errors: [
        ...COMMAND_ERRORS,
        ...POLICY_ERRORS,
        error('COMMERCE_PAYMENT_NOT_FOUND'),
        error('COMMERCE_REFUND_NOT_FOUND'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, ['expected_version', 'amount', 'reason']);
        const result = await commands.confirmRefundOutside(transactionOf(request), {
          ...onPayment(request),
          refundId: request.params.refundId,
          recordId: request.params.recordId,
          ...(body.amount === undefined ? {} : { amount: body.amount }),
          reason: body.reason,
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/manage/payments/:paymentId/refunds/:refundId/outside-records/:recordId/withdraw',
      operationId: 'withdrawRefundOutside',
      permission: PAYMENT_REFUND,
      audience: 'staff',
      versioned: true,
      errors: [
        ...COMMAND_ERRORS,
        error('COMMERCE_PAYMENT_NOT_FOUND'),
        error('COMMERCE_REFUND_NOT_FOUND'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, ['expected_version', 'reason']);
        const result = await commands.withdrawRefundOutside(transactionOf(request), {
          ...onPayment(request),
          refundId: request.params.refundId,
          recordId: request.params.recordId,
          reason: body.reason,
        });
        return ok(result.data);
      },
    }),
    // FIX-COM-005 box 4: the job ended after work was started and before it was completed, so its hold is
    // kept until staff decide: free it, or charge for the work with a second person
    route({
      method: 'GET',
      path: '/manage/payments/:paymentId/kept-hold',
      operationId: 'getKeptHoldOptions',
      permission: PAYMENT_STAFF_READ,
      audience: 'staff',
      errors: [...READ_ERRORS, error('COMMERCE_PAYMENT_NOT_FOUND')],
      handle: async (request) =>
        ok(
          await queries.getKeptHoldOptions({
            actor: actingUser(request),
            paymentId: pathId(request, 'paymentId', 'payment_id'),
            onePersonAllowed,
          }),
        ),
    }),
    route({
      method: 'POST',
      path: '/manage/payments/:paymentId/kept-hold/release',
      operationId: 'freeKeptHold',
      replay: 'advance',
      permission: PAYMENT_CAPTURE,
      audience: 'staff',
      versioned: true,
      errors: [...COMMAND_ERRORS, error('COMMERCE_PAYMENT_NOT_FOUND')],
      handle: async (request) => {
        const body = readBody(request.body, ['expected_version', 'reason']);
        const result = await commands.freeKeptHold(transactionOf(request), {
          ...onPayment(request),
          reason: body.reason,
        });
        afterCommit(request, result.followUp);
        // a hold that is gone at the provider already: nothing is sent
        return result.followUp === undefined ? ok(result.data) : accepted(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/manage/payments/:paymentId/kept-hold/charge',
      operationId: 'proposeKeptHoldCharge',
      permission: PAYMENT_CAPTURE,
      audience: 'staff',
      versioned: true,
      errors: [...COMMAND_ERRORS, error('COMMERCE_PAYMENT_NOT_FOUND')],
      handle: async (request) => {
        const body = readBody(request.body, [
          'expected_version',
          'amount',
          'charged_for',
          'evidence',
          'reason',
        ]);
        const result = await commands.proposeKeptHoldCharge(transactionOf(request), {
          ...onPayment(request),
          amount: body.amount,
          chargedFor: body.charged_for,
          evidence: body.evidence,
          reason: body.reason,
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/manage/payments/:paymentId/kept-hold/charge/confirm',
      operationId: 'confirmKeptHoldCharge',
      replay: 'advance',
      permission: PAYMENT_CAPTURE,
      audience: 'staff',
      versioned: true,
      errors: [...COMMAND_ERRORS, ...POLICY_ERRORS, error('COMMERCE_PAYMENT_NOT_FOUND')],
      handle: async (request) => {
        const body = readBody(request.body, [
          'expected_version',
          'decision_id',
          'amount',
          'reason',
        ]);
        const result = await commands.confirmKeptHoldCharge(transactionOf(request), {
          ...onPayment(request),
          decisionId: body.decision_id,
          ...(body.amount === undefined ? {} : { amount: body.amount }),
          reason: body.reason,
          onePersonAllowed,
        });
        afterCommit(request, result.followUp);
        return accepted(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/manage/payments/:paymentId/kept-hold/charge/withdraw',
      operationId: 'withdrawKeptHoldCharge',
      permission: PAYMENT_CAPTURE,
      audience: 'staff',
      versioned: true,
      errors: [...COMMAND_ERRORS, error('COMMERCE_PAYMENT_NOT_FOUND')],
      handle: async (request) => {
        const body = readBody(request.body, ['expected_version', 'decision_id', 'reason']);
        const result = await commands.withdrawKeptHoldCharge(transactionOf(request), {
          ...onPayment(request),
          decisionId: body.decision_id,
          reason: body.reason,
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/manage/payments/:paymentId/reconcile',
      operationId: 'reconcilePayment',
      replay: 'read',
      permission: PAYMENT_RECONCILE,
      audience: 'staff',
      versioned: true,
      errors: [
        ...COMMAND_ERRORS,
        error('COMMERCE_PAYMENT_NOT_FOUND'),
        error('COMMERCE_INTENT_NOT_FOUND'),
        error('COMMERCE_RECONCILIATION_NOT_APPLICABLE'),
        error('COMMERCE_PROVIDER_FACT_REQUIRED'),
        error('COMMERCE_PROVIDER_OUTCOME_NOT_ESTABLISHED'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, [
          'expected_version',
          'operation_id',
          'action',
          'reason',
          'provider_read_id',
        ]);
        const result = await commands.reconcilePayment(transactionOf(request), {
          ...onPayment(request),
          operationId: body.operation_id,
          action: body.action,
          reason: body.reason,
          ...(body.provider_read_id === undefined ? {} : { providerReadId: body.provider_read_id }),
        });
        afterCommit(request, result.followUp);
        return result.followUp === undefined ? ok(result.data) : accepted(result.data);
      },
    }),
    route({
      // G-COM-005-9: one more read of a capture whose amount differs; nothing is sent and nobody
      // types an amount
      method: 'POST',
      path: '/manage/payments/:paymentId/capture/check-again',
      operationId: 'checkCaptureAgain',
      replay: 'capture-check',
      permission: PAYMENT_RECONCILE,
      audience: 'staff',
      versioned: true,
      errors: [
        REQUEST_INVALID,
        PORT,
        VERSION_CONFLICT,
        error('COMMERCE_PROVIDER_NOT_CONFIGURED'),
        error('COMMERCE_PAYMENT_NOT_FOUND'),
        error('COMMERCE_RECONCILIATION_NOT_APPLICABLE'),
      ],
      handle: async (request) => {
        const { afterCommit: after } = request;
        if (after === undefined) throw new Error('a capture check was reached without afterCommit');
        const body = readBody(request.body, ['expected_version', 'reason']);
        const { userId } = actingUser(request);
        const result = await commands.checkCaptureAgain(transactionOf(request), {
          ...onPayment(request),
          reason: body.reason,
        });
        after(async () => {
          await captureChecks.run(result.followUp, userId);
        });
        return accepted(result.data);
      },
    }),
    route({
      // FIX-COM-002 Part 2 (P2-D3; G-COM-004-8): a person closes an item nothing else settles; the
      // expected version is the item's
      method: 'POST',
      path: '/manage/payments/:paymentId/reconciliation-items/:reconciliationItemId/resolve',
      operationId: 'resolveReconciliationItem',
      permission: PAYMENT_RECONCILE,
      audience: 'staff',
      versioned: true,
      errors: [
        REQUEST_INVALID,
        PORT,
        VERSION_CONFLICT,
        error('COMMERCE_PAYMENT_NOT_FOUND'),
        error('COMMERCE_RECONCILIATION_ITEM_NOT_FOUND'),
        error('COMMERCE_RECONCILIATION_NOT_APPLICABLE'),
        error('COMMERCE_WRITE_CONFLICT'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, ['expected_version', 'reason']);
        const result = await commands.resolveReconciliationItem(transactionOf(request), {
          ...onPayment(request),
          reconciliationItemId: pathId(request, 'reconciliationItemId', 'reconciliation_item_id'),
          reason: body.reason,
        });
        return ok(result.data);
      },
    }),
    route({
      // G-COM-005-5, G-COM-005-8: the provider's own list of the payment's disputes, read after the
      // commit. A replayed key reads nothing again: staff ask again with a new one
      method: 'POST',
      path: '/manage/payments/:paymentId/disputes/check',
      operationId: 'checkPaymentDisputes',
      permission: PAYMENT_RECONCILE,
      audience: 'staff',
      versioned: true,
      errors: [
        REQUEST_INVALID,
        PORT,
        VERSION_CONFLICT,
        error('COMMERCE_PROVIDER_NOT_CONFIGURED'),
        error('COMMERCE_PAYMENT_NOT_FOUND'),
        error('COMMERCE_RECONCILIATION_NOT_APPLICABLE'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, ['expected_version', 'reason']);
        const result = await commands.checkPaymentDisputes(transactionOf(request), {
          ...onPayment(request),
          reason: body.reason,
        });
        if (request.afterCommit === undefined) {
          throw new Error('a dispute check was reached without afterCommit');
        }
        request.afterCommit(async () => {
          await disputeChecks.run(result.checkFollowUp);
        });
        return accepted(result.data);
      },
    }),
    route({
      // G-COM-004-9 (plan D-8): the item of a provider report that matches no payment; an item of a
      // payment keeps the route above, which checks the payment first
      method: 'POST',
      path: '/manage/reconciliation-items/:reconciliationItemId/resolve',
      operationId: 'resolveUnmatchedReconciliationItem',
      permission: PAYMENT_RECONCILE,
      audience: 'staff',
      versioned: true,
      errors: [
        REQUEST_INVALID,
        PORT,
        VERSION_CONFLICT,
        error('COMMERCE_RECONCILIATION_ITEM_NOT_FOUND'),
        error('COMMERCE_RECONCILIATION_NOT_APPLICABLE'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, ['expected_version', 'reason']);
        const result = await commands.resolveUnmatchedReconciliationItem(transactionOf(request), {
          actor: actingUser(request),
          reconciliationItemId: pathId(request, 'reconciliationItemId', 'reconciliation_item_id'),
          expectedVersion: request.expectedVersion,
          reason: body.reason,
        });
        return ok(result.data);
      },
    }),
    route({
      // FIX-COM-005 box 4: an alert that money may be in the wrong place, of a payment or of none, that nothing in
      // Fixora settles; one person states how it ended at the provider and another confirms
      method: 'POST',
      path: '/manage/reconciliation-items/:reconciliationItemId/settle-outside',
      operationId: 'settleReconciliationItemOutside',
      permission: PAYMENT_RECONCILE,
      audience: 'staff',
      versioned: true,
      errors: [
        REQUEST_INVALID,
        PORT,
        VERSION_CONFLICT,
        error('COMMERCE_PAYMENT_NOT_FOUND'),
        error('COMMERCE_RECONCILIATION_ITEM_NOT_FOUND'),
        error('COMMERCE_RECONCILIATION_NOT_APPLICABLE'),
        error('COMMERCE_WRITE_CONFLICT'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, [
          'expected_version',
          'action',
          'finding',
          'statement_id',
          'reason',
        ]);
        const result = await commands.settleReconciliationItemOutside(transactionOf(request), {
          actor: actingUser(request),
          reconciliationItemId: pathId(request, 'reconciliationItemId', 'reconciliation_item_id'),
          expectedVersion: request.expectedVersion,
          action: body.action,
          reason: body.reason,
          ...(body.finding === undefined ? {} : { finding: body.finding }),
          ...(body.statement_id === undefined ? {} : { statementId: body.statement_id }),
        });
        return ok(result.data);
      },
    }),
    route({
      // G-COM-002-9 (ADR-0019, amendment 2026-12-24, part B): a person looks for, confirms or asks
      // again for a customer record whose answer was lost. The command calls the provider itself,
      // outside any transaction (ADR-0019 PC-4), and is safe to repeat on its own terms
      method: 'POST',
      path: '/manage/payments/:paymentId/reconciliation-items/:reconciliationItemId/customer-record',
      operationId: 'recoverCustomerRecord',
      permission: PAYMENT_RECONCILE,
      audience: 'staff',
      versioned: true,
      transactional: false,
      errors: [
        REQUEST_INVALID,
        PORT,
        VERSION_CONFLICT,
        error('COMMERCE_PROVIDER_NOT_CONFIGURED'),
        error('COMMERCE_PAYMENT_NOT_FOUND'),
        error('COMMERCE_RECONCILIATION_ITEM_NOT_FOUND'),
        error('COMMERCE_RECONCILIATION_NOT_APPLICABLE'),
        error('COMMERCE_PRECONDITION_NOT_MET'),
        error('COMMERCE_WRITE_CONFLICT'),
        error('COMMERCE_WRITE_REJECTED'),
      ],
      handle: async (request) =>
        ok(
          await customerRecords.recover({
            actor: actingUser(request),
            paymentId: pathId(request, 'paymentId', 'payment_id'),
            ...recovery(request),
          }),
        ),
    }),
    route({
      // G-COM-002-11 (b): the same for a contractor company's account, whose item names no payment. A
      // repeat may create the account, so it needs the key of the onboarding start
      method: 'POST',
      path: '/manage/reconciliation-items/:reconciliationItemId/payee-account',
      operationId: 'recoverPayeeAccount',
      permission: PAYEE_ONBOARD,
      audience: 'staff',
      versioned: true,
      transactional: false,
      errors: [
        REQUEST_INVALID,
        PORT,
        VERSION_CONFLICT,
        error('COMMERCE_PROVIDER_NOT_CONFIGURED'),
        error('COMMERCE_RECONCILIATION_ITEM_NOT_FOUND'),
        error('COMMERCE_RECONCILIATION_NOT_APPLICABLE'),
        error('COMMERCE_PRECONDITION_NOT_MET'),
        error('COMMERCE_WRITE_CONFLICT'),
        error('COMMERCE_WRITE_REJECTED'),
      ],
      handle: async (request) =>
        ok(await payeeAccounts.recover({ actor: actingUser(request), ...recovery(request) })),
    }),
    // ---- payouts (FIX-COM-002 Part 3; OD-W6-07 option A: a person releases each payout) -------
    route({
      method: 'POST',
      path: '/manage/payouts/:payoutId/evaluate',
      operationId: 'evaluatePayoutEligibility',
      asks: 'payout',
      permission: PAYOUT_EVALUATE,
      audience: 'staff',
      versioned: true,
      errors: [...COMMAND_ERRORS, error('COMMERCE_PAYOUT_NOT_FOUND')],
      handle: async (request) => {
        readBody(request.body, ['expected_version']);
        const result = await commands.evaluatePayoutEligibility(
          transactionOf(request),
          onPayout(request),
        );
        return ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/manage/payouts/:payoutId/release',
      operationId: 'releasePayout',
      asks: 'payout',
      replay: 'payout',
      permission: PAYOUT_RELEASE,
      audience: 'staff',
      versioned: true,
      errors: [
        ...COMMAND_ERRORS,
        error('COMMERCE_PAYOUT_NOT_FOUND'),
        error('COMMERCE_PAYOUT_NOT_ELIGIBLE'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, ['expected_version', 'reason']);
        const result = await commands.releasePayout(transactionOf(request), {
          ...onPayout(request),
          reason: body.reason,
        });
        afterPayoutCommit(request, result.followUp);
        return accepted(result.data);
      },
    }),
    route({
      // FIX-COM-002 Part 10 (owner decision 2026-12-02, OD-COM-003-03): a staff member asks again
      // for a payout whose release failed; nothing retries on its own
      method: 'POST',
      path: '/manage/payouts/:payoutId/retry',
      operationId: 'retryFailedPayout',
      asks: 'payout',
      replay: 'payout',
      permission: PAYOUT_RELEASE,
      audience: 'staff',
      versioned: true,
      errors: [
        ...COMMAND_ERRORS,
        error('COMMERCE_PAYOUT_NOT_FOUND'),
        error('COMMERCE_PAYOUT_NOT_ELIGIBLE'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, ['expected_version', 'reason']);
        const result = await commands.retryFailedPayout(transactionOf(request), {
          ...onPayout(request),
          reason: body.reason,
        });
        afterPayoutCommit(request, result.followUp);
        return accepted(result.data);
      },
    }),
    route({
      // G-COM-005-9 (owner decision 2026-12-24, test money only): a second staff member asks again for
      // a payout the provider did not take, under the same operation id and inside its window
      method: 'POST',
      path: '/manage/payouts/:payoutId/repeat',
      operationId: 'repeatPayoutRelease',
      asks: 'payout',
      replay: 'payout',
      permission: PAYOUT_RELEASE,
      audience: 'staff',
      versioned: true,
      errors: [
        ...COMMAND_ERRORS,
        error('COMMERCE_PAYOUT_NOT_FOUND'),
        error('COMMERCE_PAYOUT_NOT_ELIGIBLE'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, ['expected_version', 'reason']);
        const result = await commands.repeatPayoutRelease(transactionOf(request), {
          ...onPayout(request),
          reason: body.reason,
        });
        afterPayoutCommit(request, result.followUp);
        return accepted(result.data);
      },
    }),
    route({
      // G-COM-005-9 (rules C and D of 2026-12-24): a staff member asks again for a payout the provider
      // refused or Fixora withheld; nothing starts again on its own
      method: 'POST',
      path: '/manage/payouts/:payoutId/start-again',
      operationId: 'startPayoutAgain',
      asks: 'payout',
      replay: 'payout',
      permission: PAYOUT_RELEASE,
      audience: 'staff',
      versioned: true,
      errors: [
        ...COMMAND_ERRORS,
        error('COMMERCE_PAYOUT_NOT_FOUND'),
        error('COMMERCE_PAYOUT_NOT_ELIGIBLE'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, ['expected_version', 'reason']);
        const result = await commands.startPayoutAgain(transactionOf(request), {
          ...onPayout(request),
          reason: body.reason,
        });
        afterPayoutCommit(request, result.followUp);
        return accepted(result.data);
      },
    }),
    route({
      // FIX-COM-002 Part 11 (owner decision 2026-12-02, G-COM-002-7): a staff member starts one
      // contractor company's hosted onboarding at the provider. The command calls the provider
      // itself, outside any transaction (ADR-0019 PC-4), and is safe to repeat on its own terms
      method: 'POST',
      path: '/manage/payees/:organizationId/onboarding',
      operationId: 'startPayeeOnboarding',
      permission: PAYEE_ONBOARD,
      audience: 'staff',
      transactional: false,
      errors: [
        REQUEST_INVALID,
        PORT,
        error('COMMERCE_PROVIDER_NOT_CONFIGURED'),
        error('COMMERCE_PAYEE_NOT_FOUND'),
        error('COMMERCE_PAYEE_ALREADY_ONBOARDED'),
        error('COMMERCE_PAYEE_ONBOARDING_UNAVAILABLE'),
        error('COMMERCE_PAYEE_ONBOARDING_HELD'),
        error('COMMERCE_PRECONDITION_NOT_MET'),
        error('COMMERCE_WRITE_CONFLICT'),
        error('COMMERCE_WRITE_REJECTED'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, ['reason']);
        return created(
          await payeeOnboarding.start({
            actor: actingUser(request),
            payeeOrganizationId: pathId(request, 'organizationId', 'organization_id'),
            reason: body.reason,
            cancellation: request.signal,
          }),
        );
      },
    }),
    route({
      // FIX-OPSW-008: how far a company's payment setup is, so that the page offers its start only where it
      // can work. It asks no provider and never names the account
      method: 'GET',
      path: '/manage/payees/:organizationId/onboarding',
      operationId: 'getPayeeSetup',
      permission: PAYMENT_STAFF_READ,
      audience: 'staff',
      errors: [...READ_ERRORS, error('COMMERCE_PAYEE_NOT_FOUND')],
      handle: async (request) =>
        ok(
          await payeeOnboarding.read({
            actor: actingUser(request),
            payeeOrganizationId: pathId(request, 'organizationId', 'organization_id'),
          }),
        ),
    }),
    route({
      // G-COM-002-11 (a): another setup address for a company that has its account. Each request asks
      // the provider anew, so there is no idempotency record to answer the address again from
      method: 'POST',
      path: '/manage/payees/:organizationId/onboarding-address',
      operationId: 'renewPayeeOnboardingAddress',
      permission: PAYEE_ONBOARD,
      audience: 'staff',
      transactional: false,
      errors: [
        REQUEST_INVALID,
        PORT,
        error('COMMERCE_PROVIDER_NOT_CONFIGURED'),
        error('COMMERCE_PAYEE_NOT_FOUND'),
        error('COMMERCE_PAYEE_NOT_ONBOARDED'),
        error('COMMERCE_PAYEE_ONBOARDING_HELD'),
        error('COMMERCE_PAYEE_SETUP_FINISHED'),
        error('COMMERCE_PAYEE_PAYOUTS_NOT_HELD'),
        error('COMMERCE_PAYEE_SETUP_ADDRESS_REFUSED'),
        error('COMMERCE_PAYEE_SETUP_ADDRESS_UNAVAILABLE'),
        error('COMMERCE_PRECONDITION_NOT_MET'),
        error('COMMERCE_WRITE_CONFLICT'),
        error('COMMERCE_WRITE_REJECTED'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, ['reason']);
        return created(
          await payeeOnboarding.renewAddress({
            actor: actingUser(request),
            payeeOrganizationId: pathId(request, 'organizationId', 'organization_id'),
            reason: body.reason,
            cancellation: request.signal,
          }),
        );
      },
    }),
    route({
      // FIX-COM-002 Part 8 (G-COM-002-8): a person's READ or CONFIRM for one release call; nothing
      // is sent and no state is set by hand
      method: 'POST',
      path: '/manage/payouts/:payoutId/reconcile',
      operationId: 'reconcilePayout',
      replay: 'payout-read',
      permission: PAYMENT_RECONCILE,
      audience: 'staff',
      versioned: true,
      errors: [
        ...COMMAND_ERRORS,
        error('COMMERCE_PAYOUT_NOT_FOUND'),
        error('COMMERCE_INTENT_NOT_FOUND'),
        error('COMMERCE_RECONCILIATION_NOT_APPLICABLE'),
        error('COMMERCE_PROVIDER_FACT_REQUIRED'),
        error('COMMERCE_PROVIDER_OUTCOME_NOT_ESTABLISHED'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, [
          'expected_version',
          'operation_id',
          'action',
          'reason',
          'provider_read_id',
        ]);
        const result = await commands.reconcilePayout(transactionOf(request), {
          ...onPayout(request),
          operationId: body.operation_id,
          action: body.action,
          reason: body.reason,
          ...(body.provider_read_id === undefined ? {} : { providerReadId: body.provider_read_id }),
        });
        afterPayoutCommit(request, result.followUp);
        return result.followUp === undefined ? ok(result.data) : accepted(result.data);
      },
    }),
    route({
      method: 'GET',
      path: '/manage/payouts/:payoutId',
      operationId: 'getPayoutAsStaff',
      permission: PAYMENT_STAFF_READ,
      audience: 'staff',
      errors: [...READ_ERRORS, error('COMMERCE_PAYOUT_NOT_FOUND')],
      handle: async (request) =>
        ok(await queries.getPayoutAsStaff(pathId(request, 'payoutId', 'payout_id'))),
    }),
    route({
      // FIX-OPSW-008: the open reconciliation items, oldest first; the filter is closed
      method: 'GET',
      path: '/manage/reconciliation-items',
      operationId: 'listReconciliationItems',
      permission: PAYMENT_STAFF_READ,
      audience: 'staff',
      errors: READ_ERRORS,
      handle: async (request) => {
        if ([...request.query.keys()].some((name) => name !== 'status')) {
          throw requestInvalid(['query']);
        }
        const values = request.query.getAll('status');
        return ok(await queries.listReconciliationItems(values.length === 1 ? values[0] : null));
      },
    }),
    route({
      // G-COM-006-3: every event of one item about events nobody could read; the list above shows some
      method: 'GET',
      path: '/manage/reconciliation-items/:reconciliationItemId/unreadable-events',
      operationId: 'listUnreadableProviderEvents',
      permission: PAYMENT_STAFF_READ,
      audience: 'staff',
      errors: [...READ_ERRORS, error('COMMERCE_RECONCILIATION_ITEM_NOT_FOUND')],
      handle: async (request) => {
        if ([...request.query.keys()].some((name) => name !== 'after')) {
          throw requestInvalid(['query']);
        }
        const values = request.query.getAll('after');
        if (values.length > 1) throw requestInvalid(['after']);
        return ok(
          await queries.listUnreadableProviderEvents({
            reconciliationItemId: pathId(request, 'reconciliationItemId', 'reconciliation_item_id'),
            after: values[0],
          }),
        );
      },
    }),
    route({
      method: 'GET',
      path: '/manage/payments/:paymentId',
      operationId: 'getPaymentAsStaff',
      permission: PAYMENT_STAFF_READ,
      audience: 'staff',
      errors: [...READ_ERRORS, error('COMMERCE_PAYMENT_NOT_FOUND')],
      handle: async (request) => {
        try {
          return ok(await queries.getPaymentAsStaff(pathId(request, 'paymentId', 'payment_id')));
        } catch (failure) {
          // staff see a missing payment as missing, not as a refusal
          if (isAppError(failure) && failure.code === NOT_PERMITTED.code) {
            throw new AppError(error('COMMERCE_PAYMENT_NOT_FOUND'));
          }
          throw failure;
        }
      },
    }),
  ];
}
