import {
  ENGAGEMENT_APPLICATION_ERRORS,
  ENGAGEMENT_ERRORS,
  ENGAGEMENT_RULE_ERRORS,
  type EngagementApplication,
  type EngagementPermission,
  LIST_LIMIT,
  MESSAGE_TEMPLATE_VERSION_CREATE,
  NOTIFICATION_DELIVERY_DRILL,
  NOTIFICATION_DELIVERY_STATUS_READ,
  NOTIFICATION_MARK_READ,
  NOTIFICATION_READ,
  REFERRAL_CREATE,
  REFERRAL_READ,
  REVIEW_READ,
  REVIEW_SUBMIT,
  SUPPRESSION_CREATE,
} from '@fixora/domain-engagement/application';
import {
  DATABASE_COMMIT_UNKNOWN,
  DATABASE_SERIALIZATION_FAILURE,
  DATABASE_STATEMENT_FAILED,
  DATABASE_UNAVAILABLE,
  VERSION_CONFLICT,
} from '@fixora/platform-database';
import { AUTH_FORBIDDEN } from '@fixora/platform-auth';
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
 * The Engagement routes of FIX-ENG-002 (plan sections 3, 4, 6, D-10, D-11, D-20; ADR-0011 S5). Every
 * route declares `access`, authorised before any transaction opens. The recipient's routes check
 * their key on the caller's own `user` resource (as the identity self-service routes do) and read or
 * change only the caller's own delivered in-app notices; the staff routes live under `/api/v1/manage`
 * with the staff session rules, the two writes as power actions. Every POST is idempotent
 * (FIX-API-003) and opts in to the bounded serialization retry; mark-read carries `expected_version`
 * (FIX-API-004). The actor is `request.actor`, never a body field. A command's non-participant
 * refusal answers exactly as the Authorizer's `AUTH_FORBIDDEN`, so another person's notice, an
 * unknown one and one not yet delivered are indistinguishable (the requirement's acceptance
 * criterion). The commands FIX-ENG-004's consumers, jobs and channels run have no route. FIX-HO-014
 * Part 4 adds the private feedback of the person asked: their review of a work order and its one
 * submission (`expected_version`; another person's review and none at all answer alike).
 */
export interface EngagementRoutesOptions {
  readonly application: EngagementApplication;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const byCode = new Map(
  [...ENGAGEMENT_ERRORS, ...ENGAGEMENT_RULE_ERRORS, ...ENGAGEMENT_APPLICATION_ERRORS].map(
    (definition) => [definition.code, definition],
  ),
);
function error(code: string): ErrorDefinition {
  const definition = byCode.get(code);
  if (definition === undefined) throw new TypeError(`engagementRoutes: no error ${code}`);
  return definition;
}
const REQUEST_INVALID = error('ENGAGEMENT_REQUEST_INVALID');
const NOT_PERMITTED = error('ENGAGEMENT_ACTOR_NOT_PERMITTED');
const UNSUBSCRIBE_LINK_INVALID = error('ENGAGEMENT_UNSUBSCRIBE_LINK_INVALID');
const REFERRAL_NOT_FOUND = error('ENGAGEMENT_REFERRAL_NOT_FOUND');

function requestInvalid(fields: readonly string[]): AppError {
  return new AppError(REQUEST_INVALID, { details: { fields: [...fields] } });
}

function pathId(request: ApiRequest, param: string, field: string): string {
  const value = request.params[param];
  if (value === undefined || !UUID.test(value)) throw requestInvalid([field]);
  return value;
}

function actingUser(request: ApiRequest): { readonly type: 'user'; readonly userId: string } {
  const actor = request.actor;
  if (actor?.kind !== 'user') {
    throw new Error('an engagement route was reached without a registered actor');
  }
  return Object.freeze({ type: 'user', userId: actor.id });
}

function transactionOf(request: ApiRequest) {
  if (request.transaction === undefined) {
    throw new Error('an engagement command was reached without its request transaction');
  }
  return request.transaction;
}

/** A closed body: absent or `{}` is empty; any other shape or an unknown key is refused. */
function readBody(body: unknown, allowed: readonly string[]): Readonly<Record<string, unknown>> {
  if (body === undefined || body === null) return Object.freeze({});
  if (typeof body !== 'object' || Array.isArray(body)) throw requestInvalid(['body']);
  const record = body as Record<string, unknown>;
  if (Object.keys(record).some((field) => !allowed.includes(field))) throw requestInvalid(['body']);
  return record;
}

/** `limit`: an integer from 1 to `LIST_LIMIT`, `LIST_LIMIT` when absent. */
function pageLimit(value: string | null): number {
  if (value === null) return LIST_LIMIT;
  if (!/^[0-9]{1,3}$/.test(value)) throw requestInvalid(['limit']);
  const limit = Number(value);
  if (limit < 1 || limit > LIST_LIMIT) throw requestInvalid(['limit']);
  return limit;
}

/** An optional body `expected_version` the command compares when the record exists. */
function optionalVersion(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw requestInvalid(['expected_version']);
  }
  return value;
}

/** The caller's own user resource (as the identity self-service routes declare it). */
function self(request: ApiRequest): { type: string; id: string } | undefined {
  return request.actor?.kind === 'user' ? { type: 'user', id: request.actor.id } : undefined;
}

const ok = (data: unknown): ApiResponse => ({ status: 200, data: data as JsonValue });
const created = (data: unknown): ApiResponse => ({ status: 201, data: data as JsonValue });

export function engagementRoutes(options: EngagementRoutesOptions): RouteDefinition[] {
  const { commands, queries } = options.application;

  function route(input: {
    readonly method: 'GET' | 'POST';
    readonly path: string;
    readonly operationId: string;
    readonly permission: EngagementPermission;
    readonly audience: 'recipient' | 'staff';
    readonly versioned?: boolean;
    /** A staff power action (ADR-0014 decision 2: a sign-in within 15 minutes; plan D-10). */
    readonly powerAction?: boolean;
    readonly errors: readonly ErrorDefinition[];
    readonly handle: (request: ApiRequest) => Promise<ApiResponse>;
  }): RouteDefinition {
    const declared: RouteAccess = Object.freeze({
      permission: input.permission.permission,
      ...(input.audience === 'recipient' ? { resource: self } : {}),
    });
    return defineRoute({
      method: input.method,
      path: `${API_PREFIX}${input.path}`,
      operationId: input.operationId,
      auth: 'authenticated',
      ...(input.method === 'POST'
        ? {
            body: 'json' as const,
            idempotency: 'required' as const,
            serializationRetries: 2,
            ...(input.versioned === true ? { concurrency: 'expected-version' as const } : {}),
          }
        : {}),
      access:
        input.audience === 'staff'
          ? staffAccess(declared, { powerAction: input.powerAction === true })
          : declared,
      errors: input.errors,
      handle: async (request) => {
        try {
          return await input.handle(request);
        } catch (failure) {
          // D-11: a command-level non-participant refusal answers EXACTLY like the Authorizer's deny
          if (isAppError(failure) && failure.code === NOT_PERMITTED.code) {
            throw new AppError(AUTH_FORBIDDEN);
          }
          throw failure;
        }
      },
    });
  }

  // FIX-ENG-007 plan D-10, D-16: the marketing unsubscribe link. Anonymous (the person may not be
  // signed in; the signed token is the whole authority), composed in every environment (a link
  // already sent must keep working). The command verifies the token before any statement and runs
  // in its own transaction; whatever it refuses, and a body that is not `{ token }`, answers the one
  // `ENGAGEMENT_UNSUBSCRIBE_LINK_INVALID`, and a new or repeated success answers one fixed body, so
  // nothing tells whether a person or a notice exists. The token is never logged: the request line
  // records the route pattern, never the body or the query.
  const UNSUBSCRIBED = Object.freeze({ unsubscribed: true });
  // the command's own transaction can answer these (an anonymous route has no request transaction)
  const UNSUBSCRIBE_ERRORS = [
    UNSUBSCRIBE_LINK_INVALID,
    DATABASE_UNAVAILABLE,
    DATABASE_STATEMENT_FAILED,
    DATABASE_SERIALIZATION_FAILURE,
    DATABASE_COMMIT_UNKNOWN,
  ];
  const unsubscribe = async (token: unknown): Promise<ApiResponse> => {
    await options.application.unsubscribeFromMarketing({ token });
    return ok(UNSUBSCRIBED);
  };
  const unsubscribeRoutes = [
    defineRoute({
      method: 'POST',
      path: `${API_PREFIX}/engagement/unsubscribe`,
      operationId: 'unsubscribeFromMarketing',
      auth: 'anonymous',
      body: 'json',
      errors: UNSUBSCRIBE_ERRORS,
      handle: (request) => {
        const body: unknown = request.body;
        const token =
          typeof body === 'object' &&
          body !== null &&
          !Array.isArray(body) &&
          Object.keys(body).length === 1
            ? (body as Record<string, unknown>).token
            : undefined;
        return unsubscribe(token);
      },
    }),
    // RFC 8058: the `List-Unsubscribe` header names this endpoint with the token in the query; a
    // mail provider posts `List-Unsubscribe=One-Click` as a form body, which is not read. A `GET`
    // is not routed: reading a link never changes anything (link scanners prefetch).
    defineRoute({
      method: 'POST',
      path: `${API_PREFIX}/engagement/unsubscribe/one-click`,
      operationId: 'unsubscribeFromMarketingOneClick',
      auth: 'anonymous',
      errors: UNSUBSCRIBE_ERRORS,
      handle: (request) => {
        const tokens = request.query.getAll('token');
        return unsubscribe(tokens.length === 1 ? tokens[0] : undefined);
      },
    }),
  ];

  return [
    ...unsubscribeRoutes,
    // ---- the recipient's inbox (outline A-3; specification section 13) -------------------------
    route({
      method: 'GET',
      path: '/notifications',
      operationId: 'listNotifications',
      permission: NOTIFICATION_READ,
      audience: 'recipient',
      errors: [REQUEST_INVALID],
      handle: async (request) => {
        const limit = pageLimit(request.query.get('limit'));
        const after = request.query.get('after') ?? undefined;
        if (after !== undefined && !UUID.test(after)) throw requestInvalid(['after']);
        return ok(
          await queries.getNotifications(actingUser(request).userId, {
            limit,
            ...(after === undefined ? {} : { after }),
          }),
        );
      },
    }),
    route({
      method: 'GET',
      path: '/notifications/unread-count',
      operationId: 'getUnreadNotificationCount',
      permission: NOTIFICATION_READ,
      audience: 'recipient',
      errors: [],
      handle: async (request) =>
        ok(await queries.getUnreadNotificationCount(actingUser(request).userId)),
    }),
    route({
      method: 'POST',
      path: '/notifications/:notificationId/read',
      operationId: 'markNotificationRead',
      permission: NOTIFICATION_MARK_READ,
      audience: 'recipient',
      versioned: true,
      errors: [REQUEST_INVALID, VERSION_CONFLICT, error('ENGAGEMENT_IDEMPOTENCY_MISMATCH')],
      handle: async (request) => {
        readBody(request.body, ['expected_version']);
        const result = await commands.markNotificationRead(transactionOf(request), {
          actor: actingUser(request),
          operationId: crypto.randomUUID(),
          notificationId: pathId(request, 'notificationId', 'notification_id'),
          ...(request.expectedVersion === undefined
            ? {}
            : { expectedVersion: request.expectedVersion }),
        });
        return ok(result.data);
      },
    }),

    // ---- the private feedback of the person asked (FIX-HO-014 Part 4, plan P4-6) ----------------
    route({
      method: 'GET',
      path: '/work-orders/:workOrderId/review',
      operationId: 'getWorkOrderReview',
      permission: REVIEW_READ,
      audience: 'recipient',
      errors: [REQUEST_INVALID],
      handle: async (request) =>
        ok(
          await queries.getReviewForWorkOrder(
            actingUser(request).userId,
            pathId(request, 'workOrderId', 'work_order_id'),
          ),
        ),
    }),
    route({
      method: 'POST',
      path: '/reviews/:reviewId/submit',
      operationId: 'submitReview',
      permission: REVIEW_SUBMIT,
      audience: 'recipient',
      versioned: true,
      errors: [
        REQUEST_INVALID,
        VERSION_CONFLICT,
        error('ENGAGEMENT_IDEMPOTENCY_MISMATCH'),
        error('ENGAGEMENT_INVALID_STATE_TRANSITION'),
        error('ENGAGEMENT_WRITE_CONFLICT'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, ['expected_version', 'answers']);
        const result = await commands.submitReview(transactionOf(request), {
          actor: actingUser(request),
          operationId: crypto.randomUUID(),
          reviewId: pathId(request, 'reviewId', 'review_id'),
          ...(request.expectedVersion === undefined
            ? {}
            : { expectedVersion: request.expectedVersion }),
          answers: body.answers,
        });
        return ok(result.data);
      },
    }),

    // ---- the signed-in person's own referral (FIX-ENG-008 plan D-1, D-3, D-5, D-9) --------------
    // No route takes a referral id or another person's id: the referral is the caller's, read from
    // the actor. The answer is the reference, the state and the creation instant only (OD-W9-09
    // option B: never who joined, how many, or when).
    route({
      method: 'GET',
      path: '/referral',
      operationId: 'getReferral',
      permission: REFERRAL_READ,
      audience: 'recipient',
      errors: [REFERRAL_NOT_FOUND],
      handle: async (request) => ok(await queries.getReferral(actingUser(request).userId)),
    }),
    route({
      method: 'POST',
      path: '/referral',
      operationId: 'createReferral',
      permission: REFERRAL_CREATE,
      audience: 'recipient',
      errors: [REQUEST_INVALID],
      handle: async (request) => {
        readBody(request.body, []);
        const result = await commands.createReferral(transactionOf(request), {
          actor: actingUser(request),
        });
        return result.outcome === 'created' ? created(result.data) : ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/referral/shared',
      operationId: 'markReferralShared',
      permission: REFERRAL_CREATE,
      audience: 'recipient',
      errors: [REQUEST_INVALID, REFERRAL_NOT_FOUND, VERSION_CONFLICT],
      handle: async (request) => {
        readBody(request.body, []);
        const result = await commands.markReferralShared(transactionOf(request), {
          actor: actingUser(request),
        });
        return ok(result.data);
      },
    }),

    // ---- staff (platform administrators; plan D-10)---------------------------------------------
    route({
      method: 'POST',
      path: '/manage/message-template-versions',
      operationId: 'createMessageTemplateVersion',
      permission: MESSAGE_TEMPLATE_VERSION_CREATE,
      audience: 'staff',
      // D-10: it changes what every later notice says; the founder's list does not name it, and the
      // lead applied the stricter rule (fail closed), as FIX-SVC-002 M5 and FIX-SUP-006 D-4 did
      powerAction: true,
      errors: [
        REQUEST_INVALID,
        VERSION_CONFLICT,
        error('ENGAGEMENT_IDEMPOTENCY_MISMATCH'),
        error('ENGAGEMENT_WRITE_CONFLICT'),
        error('ENGAGEMENT_WRITE_REJECTED'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, [
          'template_key',
          'channel',
          'subject',
          'body',
          'expected_version',
        ]);
        const expectedVersion = optionalVersion(body.expected_version);
        const result = await commands.createTemplateVersion(transactionOf(request), {
          actor: actingUser(request),
          operationId: crypto.randomUUID(),
          templateKey: body.template_key,
          channel: body.channel,
          subject: body.subject,
          body: body.body,
          ...(expectedVersion === undefined ? {} : { expectedVersion }),
        });
        return result.outcome === 'created' ? created(result.data) : ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/manage/suppressions',
      operationId: 'createSuppression',
      permission: SUPPRESSION_CREATE,
      audience: 'staff',
      // D-10: no lift exists (OD-ENG-001-03), so it cannot be undone; the stricter rule (fail closed)
      powerAction: true,
      errors: [
        REQUEST_INVALID,
        error('ENGAGEMENT_IDEMPOTENCY_MISMATCH'),
        error('ENGAGEMENT_WRITE_CONFLICT'),
        error('ENGAGEMENT_WRITE_REJECTED'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, ['user_id', 'channel', 'reason_code']);
        const result = await commands.createSuppression(transactionOf(request), {
          actor: actingUser(request),
          // the suppression's id: a new one per handler run; an HTTP replay returns the stored answer
          operationId: crypto.randomUUID(),
          userId: body.user_id,
          channel: body.channel,
          reasonCode: body.reason_code,
        });
        return result.outcome === 'created' ? created(result.data) : ok(result.data);
      },
    }),
    route({
      method: 'POST',
      path: '/manage/notifications/delivery-drill',
      operationId: 'failNotificationForDrill',
      permission: NOTIFICATION_DELIVERY_DRILL,
      audience: 'staff',
      // FIX-VS-010 plan section 12: it makes a person's message fail on purpose. Off (404) unless this
      // deployment names its one test customer, which Production never can
      powerAction: true,
      errors: [
        REQUEST_INVALID,
        VERSION_CONFLICT,
        error('ENGAGEMENT_DELIVERY_DRILL_OFF'),
        error('ENGAGEMENT_DELIVERY_DRILL_NOT_READY'),
        error('ENGAGEMENT_DELIVERY_DRILL_REFUSED'),
        error('ENGAGEMENT_PORT_UNAVAILABLE'),
        error('ENGAGEMENT_IDEMPOTENCY_MISMATCH'),
        error('ENGAGEMENT_INVALID_STATE_TRANSITION'),
        error('ENGAGEMENT_WRITE_CONFLICT'),
        error('ENGAGEMENT_WRITE_REJECTED'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, [
          'recipient_user_id',
          'notification_type',
          'related_record_id',
          'reason_code',
        ]);
        const result = await commands.failNotificationForDrill(transactionOf(request), {
          actor: actingUser(request),
          recipientUserId: body.recipient_user_id,
          notificationType: body.notification_type,
          relatedRecordId: body.related_record_id,
          reasonCode: body.reason_code,
        });
        return ok(result.data);
      },
    }),
    route({
      method: 'GET',
      path: '/manage/notifications/:notificationId/delivery-status',
      operationId: 'getNotificationDeliveryStatus',
      permission: NOTIFICATION_DELIVERY_STATUS_READ,
      audience: 'staff',
      errors: [REQUEST_INVALID, error('ENGAGEMENT_NOTIFICATION_NOT_FOUND')],
      handle: async (request) =>
        ok(await queries.getDeliveryStatus(pathId(request, 'notificationId', 'notification_id'))),
    }),
  ];
}
