import {
  AUTH_FORBIDDEN,
  type AuthorizationResource,
  type PermissionDefinition,
  authorize,
} from '@fixora/platform-auth';
import { type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError, type ErrorDefinition, isAppError } from '@fixora/platform-errors';
import { NOOP_TELEMETRY, type Telemetry, defineCounter } from '@fixora/platform-observability';
import type { JsonValue } from '@fixora/shared-types';

import {
  AI_ROLLOUT_DECIDE,
  AI_ROLLOUT_PROPOSE,
  AI_ROLLOUT_READ,
  AI_VERSION_REGISTER,
  type CommandResult,
  DIAGNOSIS_AI_ROLLOUT_ERRORS,
  DIAGNOSIS_APPLICATION_ERRORS,
  DIAGNOSIS_ERRORS,
  DIAGNOSIS_LABEL_ERRORS,
  DIAGNOSIS_SAFETY_ERRORS,
  DIAGNOSIS_TRANSITION_ERRORS,
  DIAGNOSTIC_CREATE,
  DIAGNOSTIC_EVIDENCE_READ,
  DIAGNOSTIC_MEDIA_UPLOAD,
  DIAGNOSTIC_READ,
  DIAGNOSTIC_REVIEW_COMPLETE,
  DIAGNOSTIC_REVIEW_READ,
  DIAGNOSTIC_SUBMIT,
  type DiagnosisApplication,
  type DiagnosisPermission,
  type LabelPurpose,
  type PropertyContext,
  type ReadEquipmentLabelInput,
  type UserActor,
} from '@fixora/domain-diagnosis-ai/application';

import {
  API_PREFIX,
  type ApiRequest,
  type ApiResponse,
  type RouteAccess,
  type RouteDefinition,
  type RouteHandler,
  defineRoute,
} from '../http/router.js';
import { staffAccess } from '../http/staff-access.js';

/**
 * The Diagnosis & AI routes (FIX-DIAG-002 decisions D-1, D-4, D-5, D-21; API & Contract
 * Specification sections 13 and 18, 19, 20). Every route declares `access` (ADR-0011 S5), authorised
 * before any transaction opens. A case route authorises on `property:<the case's property>`: the
 * resource function first asks `diagnostic.read` there, and a deny or an unknown case answers
 * `DIAGNOSIS_CASE_NOT_FOUND`, the same as an unknown id (AC-02). Every `POST` is idempotent
 * (FIX-API-003); each handler run uses a fresh `operationId`, so a replay never reaches it. The
 * property context is read through `propertyContext`, which the bootstrap builds over Home
 * Intelligence (S4); this module reaches no other domain's application entry
 * (`ARCH_ROUTE_SINGLE_APPLICATION`). Only the routes the requirement lists are exposed.
 */
/**
 * Refusals of the Diagnosis routes by operation and stable code (FIX-DIAG-005 M5, the pattern of
 * `trust_risk.route.refused`): an error thrown by a resource function or a handler, which includes
 * the refusal of a user who is not the named reviewer. Labels are closed values, never an identifier.
 * A denial by the authoriser itself (401, 403) is refused before either runs: the pipeline counts it
 * on `http.server.denied` and logs it (`operation_id`, `status` and `error_code`).
 */
export const DIAGNOSIS_ROUTE_REFUSED = defineCounter({
  name: 'diagnosis.route.refused',
  unit: '1',
  description:
    'Diagnosis requests refused by a handler or resource function, by operation id and stable error code',
  labels: ['operation', 'error_code'],
});

export interface DiagnosisRoutesOptions {
  /** Counts the refusals above; no counting when absent. */
  readonly telemetry?: Telemetry;
  readonly application: DiagnosisApplication;
  /**
   * FIX-DIAG-013 (ADR-0011 S4, S5): what a technician's label read needs from Service Execution,
   * Fulfillment and Supply, composed by the bootstrap (`composition/label-reading.ts`).
   */
  readonly workOrderLabels: WorkOrderLabelFacts;
  /** Built by the bootstrap over Home Intelligence (D-3); `undefined` for an unknown property. */
  readonly propertyContext: (propertyId: string) => Promise<PropertyContext | undefined>;
}

/** The facts of a work order a label read is decided on; every one is read at decision time. */
export interface WorkOrderLabelFacts {
  /** The permission a technician records parts with; no key of its own exists for a label read. */
  readonly permission: PermissionDefinition;
  /** The company of the work order's technician; `undefined` for an unknown work order. */
  readonly organizationOf: (workOrderId: string) => Promise<string | undefined>;
  /** Whether the user is the technician this work order is assigned to now. */
  readonly isAssignedTechnician: (userId: string, workOrderId: string) => Promise<boolean>;
  /** The homeowner who made the request, whose media capture consent covers the photo. */
  readonly homeownerOf: (workOrderId: string) => Promise<string | undefined>;
  /** The home the work is at, whose reads of the day are counted. */
  readonly propertyOf: (workOrderId: string) => Promise<string | undefined>;
}

/** The rate-limit bucket of a label read, both purposes together (FIX-SEC-002 D12). */
export const LABEL_READ_BUCKET = 'equipment-label-read';

/** The JSON around the photo: `{"purpose":"...","photo_base64":"..."}`. */
const LABEL_BODY_OVERHEAD_BYTES = 1024;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const byCode = new Map(
  [
    ...DIAGNOSIS_ERRORS,
    ...DIAGNOSIS_TRANSITION_ERRORS,
    ...DIAGNOSIS_SAFETY_ERRORS,
    ...DIAGNOSIS_APPLICATION_ERRORS,
    ...DIAGNOSIS_AI_ROLLOUT_ERRORS,
    ...DIAGNOSIS_LABEL_ERRORS,
  ].map((definition) => [definition.code, definition]),
);
function error(code: string): ErrorDefinition {
  const definition = byCode.get(code);
  if (definition === undefined) throw new TypeError(`diagnosisRoutes: no error ${code}`);
  return definition;
}
const CASE_NOT_FOUND = error('DIAGNOSIS_CASE_NOT_FOUND');
const REVIEW_NOT_FOUND = error('DIAGNOSIS_REVIEW_NOT_FOUND');
const REQUEST_INVALID = error('DIAGNOSIS_REQUEST_INVALID');

const READ_ERRORS: readonly ErrorDefinition[] = Object.freeze([REQUEST_INVALID, CASE_NOT_FOUND]);
const COMMAND_ERRORS: readonly ErrorDefinition[] = Object.freeze([
  REQUEST_INVALID,
  CASE_NOT_FOUND,
  VERSION_CONFLICT,
  ...DIAGNOSIS_TRANSITION_ERRORS,
  error('DIAGNOSIS_WRITE_REJECTED'),
]);
const MEDIA_ERRORS: readonly ErrorDefinition[] = Object.freeze([
  REQUEST_INVALID,
  CASE_NOT_FOUND,
  VERSION_CONFLICT,
  error('DIAGNOSIS_MEDIA_LIMITS_NOT_SET'),
  error('DIAGNOSIS_MEDIA_CONSENT_REQUIRED'),
  error('DIAGNOSIS_CONSENT_UNAVAILABLE'),
  error('DIAGNOSIS_STORAGE_UNAVAILABLE'),
  error('DIAGNOSIS_MEDIA_NOT_FOUND'),
  error('DIAGNOSIS_MEDIA_NOT_UPLOADED'),
  error('DIAGNOSIS_MEDIA_MISMATCH'),
  error('DIAGNOSIS_MEDIA_LIMIT_EXCEEDED'),
  error('DIAGNOSIS_CASE_NOT_EDITABLE'),
  error('DIAGNOSIS_WRITE_REJECTED'),
]);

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

function actingUser(request: ApiRequest): UserActor {
  const actor = request.actor;
  if (actor?.kind !== 'user') {
    // createRequestListener makes this unreachable on a route without allowUnregistered
    throw new Error('a diagnosis route was reached without a registered actor');
  }
  return Object.freeze({ type: 'user', userId: actor.id });
}

function transactionOf(request: ApiRequest): Transaction {
  if (request.transaction === undefined) {
    throw new Error('a diagnosis command was reached without its request transaction');
  }
  return request.transaction;
}

function respond<D>(result: CommandResult<D>, status: 200 | 201 | 202): ApiResponse {
  return { status, data: result.data as unknown as JsonValue };
}

const ok = (data: unknown): ApiResponse => ({ status: 200, data: data as JsonValue });

function access(declared: DiagnosisPermission, resource?: RouteAccess['resource']): RouteAccess {
  const permission: PermissionDefinition = declared.permission;
  return Object.freeze({ permission, ...(resource === undefined ? {} : { resource }) });
}

export function diagnosisRoutes(options: DiagnosisRoutesOptions): RouteDefinition[] {
  const { application, propertyContext, workOrderLabels } = options;
  const { commands, queries } = application;
  const refused = (options.telemetry ?? NOOP_TELEMETRY).counter(DIAGNOSIS_ROUTE_REFUSED);

  function counted<A extends unknown[], R>(
    operationId: string,
    work: (...args: A) => Promise<R> | R,
  ): (...args: A) => Promise<R> {
    return async (...args: A) => {
      try {
        return await work(...args);
      } catch (error) {
        if (isAppError(error)) {
          try {
            refused.add(1, { operation: operationId, error_code: error.code });
          } catch {
            // telemetry never changes an outcome
          }
        }
        throw error;
      }
    };
  }

  /** `property:<id>` of the case after `diagnostic.read` on it; a deny is the not-found answer. */
  async function visibleCase(request: ApiRequest): Promise<AuthorizationResource> {
    const caseId = pathId(request, 'diagnosticId', 'diagnostic_case_id');
    const propertyId = await queries.resolveCaseProperty(caseId);
    if (propertyId === undefined) throw new AppError(CASE_NOT_FOUND);
    const resource: AuthorizationResource = Object.freeze({ type: 'property', id: propertyId });
    try {
      await authorize(
        { principal: request.principal, permission: DIAGNOSTIC_READ.permission, resource },
        { authorizer: request.authorizer },
      );
    } catch (failure) {
      if (isAppError(failure) && failure.code === AUTH_FORBIDDEN.code) {
        throw new AppError(CASE_NOT_FOUND);
      }
      throw failure;
    }
    return resource;
  }

  const onCase = (request: ApiRequest): AuthorizationResource =>
    Object.freeze({
      type: 'diagnostic_case',
      id: pathId(request, 'diagnosticId', 'diagnostic_case_id'),
    });

  async function onReviewCase(request: ApiRequest): Promise<AuthorizationResource> {
    const reviewId = pathId(request, 'reviewId', 'review_id');
    const caseId = await queries.resolveReviewCase(reviewId);
    // L2: an unknown review is not answered 404 here, before authorisation, or a caller without the
    // permission could tell known ids from unknown ones. It resolves to a resource that exists for
    // nobody; the pipeline refuses a non-reviewer 403 either way, and a reviewer meets the command's
    // own REVIEW_NOT_FOUND.
    return Object.freeze({ type: 'diagnostic_case', id: caseId ?? reviewId });
  }

  async function contextOf(propertyId: string): Promise<PropertyContext> {
    const context = await propertyContext(propertyId);
    if (context === undefined) throw new AppError(CASE_NOT_FOUND);
    return context;
  }

  function route(input: {
    readonly method: 'GET' | 'POST';
    readonly path: string;
    readonly operationId: string;
    readonly permission: DiagnosisPermission;
    readonly resource?: RouteAccess['resource'];
    readonly versioned?: boolean;
    /** A staff route (FIX-SEC-004 Part 1): two factors and the staff session age. */
    readonly staff?: boolean;
    /** A staff power action (ADR-0014 decision 2): also a sign-in within 15 minutes. */
    readonly powerAction?: boolean;
    readonly errors: readonly ErrorDefinition[];
    readonly handle: RouteHandler;
  }): RouteDefinition {
    const resource = input.resource;
    const declared = access(
      input.permission,
      resource === undefined
        ? undefined
        : counted(input.operationId, (request: ApiRequest) => resource(request)),
    );
    return defineRoute({
      method: input.method,
      path: `${API_PREFIX}${input.path}`,
      operationId: input.operationId,
      auth: 'authenticated',
      ...(input.method === 'POST'
        ? { body: 'json' as const, idempotency: 'required' as const }
        : {}),
      ...(input.versioned === true ? { concurrency: 'expected-version' as const } : {}),
      access:
        input.staff === true
          ? staffAccess(declared, { powerAction: input.powerAction === true })
          : declared,
      errors: input.errors,
      handle: counted(input.operationId, input.handle),
    });
  }

  const caseCommand = (request: ApiRequest) => ({
    actor: actingUser(request),
    operationId: crypto.randomUUID(),
    caseId: pathId(request, 'diagnosticId', 'diagnostic_case_id'),
    body: request.body,
  });
  const reviewCommand = (request: ApiRequest) => ({
    actor: actingUser(request),
    operationId: crypto.randomUUID(),
    reviewId: pathId(request, 'reviewId', 'review_id'),
    body: request.body,
  });
  const caseId = (request: ApiRequest): string =>
    pathId(request, 'diagnosticId', 'diagnostic_case_id');

  let labelReadsRunning = 0;
  /** One bound for both label routes: each read holds its photo in this process's memory (D-9). */
  const enterLabelRead = (maxReadsAtOnce: number) => () => {
    if (labelReadsRunning >= maxReadsAtOnce) {
      throw new AppError(error('DIAGNOSIS_LABEL_CHECK_UNAVAILABLE'));
    }
    labelReadsRunning += 1;
    return () => {
      labelReadsRunning -= 1;
    };
  };

  /**
   * FIX-DIAG-013 (A-55): one label photo in the body, a proposal out. The relation, the consent and
   * the availability are checked before the body is read and again before the photo is used. Not
   * idempotent by replay (O-3): the key refuses a second read while the first is running. Where a
   * reader is composed the route has its own body limit and is counted, so no composition can pay
   * for reads without a rate limit, and only so many run at once; where none is, no body is ever read.
   */
  function labelRoute(input: {
    readonly path: string;
    readonly operationId: string;
    readonly purpose: LabelPurpose;
    readonly access: RouteAccess;
    readonly read: (request: ApiRequest) => Omit<ReadEquipmentLabelInput, 'actor' | 'purpose'>;
  }): RouteDefinition {
    const composed = application.labelReading;
    const readOf = (request: ApiRequest): ReadEquipmentLabelInput => ({
      actor: actingUser(request),
      purpose: input.purpose,
      ...input.read(request),
    });
    return defineRoute({
      method: 'POST',
      path: `${API_PREFIX}${input.path}`,
      operationId: input.operationId,
      auth: 'authenticated',
      body: 'json',
      idempotency: 'exclusive',
      ...(composed === undefined
        ? {}
        : {
            bodyLimitBytes: Math.ceil(composed.maxPhotoBytes / 3) * 4 + LABEL_BODY_OVERHEAD_BYTES,
            rateLimit: { bucket: LABEL_READ_BUCKET },
            outsideCallTimeoutMs: composed.timeoutMs,
            admission: enterLabelRead(composed.maxReadsAtOnce),
          }),
      access: input.access,
      errors: [
        REQUEST_INVALID,
        error('DIAGNOSIS_MEDIA_CONSENT_REQUIRED'),
        // only a technician's purpose can be refused as such (OD-W12-04)
        ...DIAGNOSIS_LABEL_ERRORS.filter(
          (each) =>
            input.purpose === 'WORK_ORDER_EQUIPMENT' ||
            each.code !== 'DIAGNOSIS_LABEL_PURPOSE_NOT_PERMITTED',
        ),
      ],
      beforeBody: counted(input.operationId, (request: ApiRequest) =>
        queries.assertLabelMayBeRead(readOf(request)),
      ),
      handle: counted(input.operationId, async (request: ApiRequest) =>
        ok(
          await queries.extractEquipmentIdentity({
            ...readOf(request),
            body: request.body,
            signal: request.signal,
            onReaderCall: () => {
              // a paid read is never answered with an error the client repeats by itself
              if (request.answerFailuresWith === undefined) {
                throw new Error('a label read needs a route that marks a paid call');
              }
              request.answerFailuresWith(error('DIAGNOSIS_LABEL_READ_FAILED'));
            },
          }),
        ),
      ),
    });
  }

  /** The caller may upload media for the property, asked of the authoriser again at each check. */
  async function mayUploadFor(request: ApiRequest, propertyId: string): Promise<boolean> {
    try {
      await authorize(
        {
          principal: request.principal,
          permission: DIAGNOSTIC_MEDIA_UPLOAD.permission,
          resource: { type: 'property', id: propertyId },
        },
        { authorizer: request.authorizer },
      );
      return true;
    } catch (failure) {
      if (isAppError(failure) && failure.code === AUTH_FORBIDDEN.code) return false;
      throw failure;
    }
  }

  return [
    labelRoute({
      path: '/properties/:propertyId/equipment-label-reads',
      operationId: 'readEquipmentLabel',
      purpose: 'HOMEOWNER_EQUIPMENT',
      access: access(DIAGNOSTIC_MEDIA_UPLOAD, (request) =>
        Object.freeze({ type: 'property', id: pathId(request, 'propertyId', 'property_id') }),
      ),
      read: (request) => {
        const propertyId = pathId(request, 'propertyId', 'property_id');
        return {
          subjectId: propertyId,
          relation: {
            mayRead: () => mayUploadFor(request, propertyId),
            // the person taking the photo consents for themselves
            consentingUser: () => Promise.resolve(actingUser(request).userId),
            property: () => Promise.resolve(propertyId),
          },
        };
      },
    }),
    labelRoute({
      path: '/technician/work-orders/:workOrderId/equipment-label-reads',
      operationId: 'readEquipmentLabelAsTechnician',
      purpose: 'WORK_ORDER_EQUIPMENT',
      access: Object.freeze({
        permission: workOrderLabels.permission,
        organization: (request: ApiRequest) =>
          workOrderLabels.organizationOf(pathId(request, 'workOrderId', 'work_order_id')),
      }),
      read: (request) => {
        const workOrderId = pathId(request, 'workOrderId', 'work_order_id');
        return {
          subjectId: workOrderId,
          relation: {
            mayRead: () =>
              workOrderLabels.isAssignedTechnician(actingUser(request).userId, workOrderId),
            consentingUser: () => workOrderLabels.homeownerOf(workOrderId),
            property: () => workOrderLabels.propertyOf(workOrderId),
          },
        };
      },
    }),
    route({
      method: 'POST',
      path: '/diagnostics',
      operationId: 'createDiagnosticCase',
      permission: DIAGNOSTIC_CREATE,
      resource: (request) => {
        const body = request.body;
        const id =
          typeof body === 'object' && body !== null
            ? (body as Record<string, unknown>).property_id
            : undefined;
        if (typeof id !== 'string' || !UUID.test(id)) throw requestInvalid(['property_id']);
        return Object.freeze({ type: 'property', id });
      },
      errors: [
        REQUEST_INVALID,
        CASE_NOT_FOUND,
        error('DIAGNOSIS_PROPERTY_ARCHIVED'),
        error('DIAGNOSIS_WRITE_REJECTED'),
      ],
      handle: async (request) => {
        const { property_id: propertyId, ...rest } = request.body as Record<string, unknown>;
        return respond(
          await commands.createDiagnosticCase(transactionOf(request), {
            actor: actingUser(request),
            body: rest,
            propertyContext: await contextOf(propertyId as string),
          }),
          201,
        );
      },
    }),
    route({
      method: 'GET',
      path: '/diagnostics/:diagnosticId',
      operationId: 'getDiagnosticCase',
      permission: DIAGNOSTIC_READ,
      resource: visibleCase,
      errors: READ_ERRORS,
      handle: async (request) => ok(await queries.getDiagnosticCase(caseId(request))),
    }),
    route({
      // A-33 (FIX-HO-006): the open cases of one property, so a household can resume one
      method: 'GET',
      path: '/diagnostics',
      operationId: 'listDiagnosticCases',
      permission: DIAGNOSTIC_READ,
      resource: (request) => {
        const id = request.query.get('property_id');
        if (id === null || !UUID.test(id)) throw requestInvalid(['property_id']);
        return Object.freeze({ type: 'property', id });
      },
      errors: [REQUEST_INVALID],
      handle: async (request) => {
        const id = request.query.get('property_id');
        if (id === null || !UUID.test(id)) throw requestInvalid(['property_id']);
        return ok(await queries.listDiagnosticCases(id));
      },
    }),
    route({
      // A-32 (FIX-HO-006): the step a household sees, derived from stored facts
      method: 'GET',
      path: '/diagnostics/:diagnosticId/analysis-status',
      operationId: 'getAnalysisStatus',
      permission: DIAGNOSTIC_READ,
      resource: visibleCase,
      errors: READ_ERRORS,
      handle: async (request) => ok(await queries.getAnalysisStatus(caseId(request))),
    }),
    route({
      method: 'GET',
      path: '/diagnostics/:diagnosticId/intake-questions',
      operationId: 'getIntakeQuestions',
      permission: DIAGNOSTIC_READ,
      resource: visibleCase,
      errors: READ_ERRORS,
      handle: async (request) => ok(await queries.getIntakeQuestions(caseId(request))),
    }),
    route({
      // A-18: the server safety check on a draft case, before the camera opens; changes nothing
      method: 'POST',
      path: '/diagnostics/:diagnosticId/safety-check',
      operationId: 'checkCaseSafety',
      permission: DIAGNOSTIC_SUBMIT,
      resource: visibleCase,
      errors: [
        REQUEST_INVALID,
        CASE_NOT_FOUND,
        error('DIAGNOSIS_CASE_NOT_EDITABLE'),
        error('DIAGNOSIS_PROPERTY_ARCHIVED'),
        error('DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE'),
        error('DIAGNOSIS_WRITE_REJECTED'),
      ],
      handle: async (request) => {
        const propertyId = await queries.resolveCaseProperty(caseId(request));
        if (propertyId === undefined) throw new AppError(CASE_NOT_FOUND);
        return respond(
          await commands.checkCaseSafety(transactionOf(request), {
            ...caseCommand(request),
            propertyContext: await contextOf(propertyId),
          }),
          200,
        );
      },
    }),
    route({
      method: 'GET',
      path: '/diagnostics/:diagnosticId/capture-requirements',
      operationId: 'getCaptureRequirements',
      permission: DIAGNOSTIC_READ,
      resource: visibleCase,
      errors: READ_ERRORS,
      handle: async (request) => ok(await queries.getCaptureRequirements(caseId(request))),
    }),
    route({
      method: 'POST',
      path: '/diagnostics/:diagnosticId/submit',
      operationId: 'submitDiagnosticCase',
      permission: DIAGNOSTIC_SUBMIT,
      resource: visibleCase,
      versioned: true,
      errors: [
        ...COMMAND_ERRORS,
        error('DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE'),
        error('DIAGNOSIS_MEDIA_UNVERIFIED'),
        error('DIAGNOSIS_PROPERTY_ARCHIVED'),
      ],
      handle: async (request) => {
        const propertyId = await queries.resolveCaseProperty(caseId(request));
        if (propertyId === undefined) throw new AppError(CASE_NOT_FOUND);
        return respond(
          await commands.submitDiagnosticCase(transactionOf(request), {
            ...caseCommand(request),
            propertyContext: await contextOf(propertyId),
          }),
          202,
        );
      },
    }),
    route({
      method: 'POST',
      path: '/diagnostics/:diagnosticId/media/upload-requests',
      operationId: 'requestMediaUpload',
      permission: DIAGNOSTIC_MEDIA_UPLOAD,
      resource: visibleCase,
      // A-18: the server safety check runs before a link is issued
      errors: [
        ...MEDIA_ERRORS,
        error('DIAGNOSIS_SAFETY_CHECK_DENIED'),
        error('DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE'),
      ],
      handle: async (request) => {
        const propertyId = await queries.resolveCaseProperty(caseId(request));
        if (propertyId === undefined) throw new AppError(CASE_NOT_FOUND);
        return respond(
          await commands.requestMediaUpload(transactionOf(request), {
            ...caseCommand(request),
            propertyContext: await contextOf(propertyId),
          }),
          201,
        );
      },
    }),
    route({
      method: 'POST',
      path: '/diagnostics/:diagnosticId/media/:assetId/confirm',
      operationId: 'confirmMediaUpload',
      permission: DIAGNOSTIC_MEDIA_UPLOAD,
      resource: visibleCase,
      errors: MEDIA_ERRORS,
      handle: async (request) =>
        respond(
          await commands.confirmMediaUpload(transactionOf(request), {
            actor: actingUser(request),
            operationId: crypto.randomUUID(),
            caseId: caseId(request),
            assetId: pathId(request, 'assetId', 'asset_id'),
            cancellation: request.signal,
          }),
          200,
        ),
    }),
    route({
      method: 'POST',
      path: '/diagnostics/:diagnosticId/intake-answers',
      operationId: 'recordIntakeAnswer',
      permission: DIAGNOSTIC_CREATE,
      resource: visibleCase,
      versioned: true,
      errors: [...COMMAND_ERRORS, error('DIAGNOSIS_CASE_NOT_EDITABLE')],
      handle: async (request) =>
        respond(
          await commands.recordIntakeAnswer(transactionOf(request), caseCommand(request)),
          200,
        ),
    }),
    route({
      method: 'POST',
      path: '/diagnostics/:diagnosticId/media/:assetId/abandon',
      operationId: 'abandonMediaUpload',
      permission: DIAGNOSTIC_MEDIA_UPLOAD,
      resource: visibleCase,
      errors: [...MEDIA_ERRORS, error('DIAGNOSIS_MEDIA_VERIFIED')],
      handle: async (request) =>
        respond(
          await commands.abandonMediaUpload(transactionOf(request), {
            actor: actingUser(request),
            operationId: crypto.randomUUID(),
            caseId: caseId(request),
            assetId: pathId(request, 'assetId', 'asset_id'),
          }),
          200,
        ),
    }),
    route({
      method: 'GET',
      path: '/diagnostics/:diagnosticId/result',
      operationId: 'getPreliminaryResult',
      permission: DIAGNOSTIC_READ,
      resource: visibleCase,
      errors: [...READ_ERRORS, error('DIAGNOSIS_RESULT_NOT_READY')],
      handle: async (request) => ok(await queries.getPreliminaryResult(caseId(request))),
    }),
    route({
      method: 'GET',
      path: '/manage/diagnostic-reviews',
      staff: true,
      operationId: 'listHumanReviewQueue',
      permission: DIAGNOSTIC_REVIEW_READ,
      errors: [],
      handle: async () => ok(await queries.listHumanReviewQueue()),
    }),
    route({
      method: 'POST',
      path: '/manage/diagnostic-reviews/:reviewId/start',
      staff: true,
      operationId: 'startHumanReview',
      permission: DIAGNOSTIC_REVIEW_COMPLETE,
      resource: onReviewCase,
      versioned: true,
      errors: [...COMMAND_ERRORS, REVIEW_NOT_FOUND],
      handle: async (request) =>
        respond(
          await commands.startHumanReview(transactionOf(request), reviewCommand(request)),
          200,
        ),
    }),
    route({
      method: 'POST',
      path: '/manage/diagnostic-reviews/:reviewId/complete',
      staff: true,
      operationId: 'completeHumanReview',
      permission: DIAGNOSTIC_REVIEW_COMPLETE,
      resource: onReviewCase,
      versioned: true,
      // CASE_HELD: a reviewer cannot clear the refusal of a refused case (amendment A-13)
      errors: [...COMMAND_ERRORS, REVIEW_NOT_FOUND, error('DIAGNOSIS_CASE_HELD')],
      handle: async (request) =>
        respond(
          await commands.completeHumanReview(transactionOf(request), reviewCommand(request)),
          200,
        ),
    }),
    route({
      method: 'POST',
      path: '/manage/diagnostic-reviews/:reviewId/close-with-safety-guidance',
      staff: true,
      operationId: 'closeWithSafetyGuidance',
      permission: DIAGNOSTIC_REVIEW_COMPLETE,
      resource: onReviewCase,
      versioned: true,
      // the named reviewer's close of a safety case (amendment A-12): the acting user must be the
      // reviewer the review names; the case becomes CLOSED and is never a result
      errors: [
        ...COMMAND_ERRORS,
        REVIEW_NOT_FOUND,
        error('DIAGNOSIS_ACTOR_NOT_PERMITTED'),
        error('DIAGNOSIS_NOT_SAFETY_CASE'),
        error('DIAGNOSIS_SAFETY_GUIDANCE_NOT_APPROVED'),
      ],
      handle: async (request) =>
        respond(
          await commands.closeWithSafetyGuidance(transactionOf(request), reviewCommand(request)),
          200,
        ),
    }),
    route({
      method: 'POST',
      path: '/manage/diagnostic-reviews/:reviewId/conclude-with-result',
      staff: true,
      operationId: 'concludeHeldCaseWithResult',
      permission: DIAGNOSTIC_REVIEW_COMPLETE,
      resource: onReviewCase,
      versioned: true,
      // the named reviewer's own preliminary result for a case held for a person, i.e. one with no
      // active safety policy (amendment A-20); a refused case is still CASE_HELD
      errors: [
        ...COMMAND_ERRORS,
        REVIEW_NOT_FOUND,
        error('DIAGNOSIS_ACTOR_NOT_PERMITTED'),
        error('DIAGNOSIS_CASE_HELD'),
        error('DIAGNOSIS_NOT_HELD_FOR_PERSON'),
        error('DIAGNOSIS_ESTIMATE_FIGURE_REFUSED'),
        error('DIAGNOSIS_DIY_OUTCOME_REFUSED'),
        error('DIAGNOSIS_SCOPE_TEXT_NOT_APPROVED'),
        error('DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED'),
        error('DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT'),
        // A-52 (FIX-DIAG-010): the reviewer's bookable trade, checked against Supply's trades
        error('DIAGNOSIS_TRADE_UNKNOWN'),
        error('DIAGNOSIS_TRADE_CATALOG_UNAVAILABLE'),
      ],
      handle: async (request) =>
        respond(
          await commands.concludeHeldCaseWithResult(transactionOf(request), reviewCommand(request)),
          200,
        ),
    }),
    route({
      method: 'GET',
      path: '/manage/diagnostics/held',
      staff: true,
      operationId: 'listHeldCases',
      permission: DIAGNOSTIC_REVIEW_READ,
      // the cases a reviewer can route, with the version to send (amendment A-22)
      errors: [],
      handle: async () => ok(await queries.listHeldCases()),
    }),
    route({
      method: 'POST',
      path: '/manage/diagnostics/:diagnosticId/route-to-review',
      staff: true,
      operationId: 'routeHeldCaseToReview',
      permission: DIAGNOSTIC_REVIEW_COMPLETE,
      resource: onCase,
      versioned: true,
      // a case the safety check refused, or whose media failed, reaches a reviewer (amendment A-13)
      errors: [...COMMAND_ERRORS, error('DIAGNOSIS_CASE_NOT_HELD')],
      handle: async (request) =>
        respond(
          await commands.routeHeldCaseToReview(transactionOf(request), caseCommand(request)),
          200,
        ),
    }),
    route({
      method: 'GET',
      path: '/manage/diagnostics/:diagnosticId/evidence',
      staff: true,
      operationId: 'getDiagnosticEvidence',
      permission: DIAGNOSTIC_EVIDENCE_READ,
      resource: onCase,
      errors: [
        ...READ_ERRORS,
        error('DIAGNOSIS_STORAGE_UNAVAILABLE'),
        error('DIAGNOSIS_CASE_NOT_UNDER_REVIEW'),
      ],
      handle: async (request) =>
        ok(
          await queries.getDiagnosticEvidence({
            caseId: caseId(request),
            actor: actingUser(request),
          }),
        ),
    }),
    // G-HO-004-1: what the household answered to the safety questions, for the reviewer of the case
    route({
      method: 'GET',
      path: '/manage/diagnostics/:diagnosticId/safety-answers',
      staff: true,
      operationId: 'getSafetyAnswers',
      permission: DIAGNOSTIC_EVIDENCE_READ,
      resource: onCase,
      errors: [...READ_ERRORS, error('DIAGNOSIS_CASE_NOT_UNDER_REVIEW')],
      handle: async (request) =>
        ok(
          await queries.getSafetyAnswers({
            caseId: caseId(request),
            actor: actingUser(request),
          }),
        ),
    }),
    route({
      method: 'GET',
      path: '/manage/diagnostics/:diagnosticId/trace',
      staff: true,
      operationId: 'getAITrace',
      permission: DIAGNOSTIC_REVIEW_READ,
      errors: READ_ERRORS,
      handle: async (request) => ok(await queries.getAITrace(caseId(request))),
    }),
    // FIX-DIAG-011 (plan D-15; founder round 27, OD-W9-17): version registration and the AI rollout
    // record, platform_admin only. Registering and proposing record a governed value and approving
    // activates one, so each is a power action (OD-W8-24 A, as createMessageTemplateVersion and
    // approvePolicyVersion); a decline activates nothing
    ...(
      [
        ['models', 'registerModelVersion', commands.registerModelVersion],
        ['prompts', 'registerPromptVersion', commands.registerPromptVersion],
        ['rules', 'registerRuleVersion', commands.registerRuleVersion],
      ] as const
    ).map(([kind, operationId, command]) =>
      route({
        method: 'POST',
        path: `/manage/ai-versions/${kind}`,
        staff: true,
        powerAction: true,
        operationId,
        permission: AI_VERSION_REGISTER,
        errors: [
          REQUEST_INVALID,
          error('DIAGNOSIS_REASON_REQUIRED'),
          error('DIAGNOSIS_VERSION_RECORD_CONFLICT'),
          error('DIAGNOSIS_WRITE_REJECTED'),
          ...(kind === 'models' ? [error('DIAGNOSIS_AI_PROVIDER_CHANGE_NOT_A_ROLLOUT')] : []),
        ],
        handle: async (request) => {
          const result: CommandResult<{ readonly created: boolean }> = await command(
            transactionOf(request),
            { actor: actingUser(request), body: request.body },
          );
          // an identical registration is idempotent: the stored record, 200 and no audit row
          return respond(result, result.data.created ? 201 : 200);
        },
      }),
    ),
    route({
      method: 'GET',
      path: '/manage/ai-versions',
      staff: true,
      operationId: 'listAiVersions',
      permission: AI_ROLLOUT_READ,
      errors: [],
      handle: async () => ok(await queries.listAiVersions()),
    }),
    route({
      method: 'GET',
      path: '/manage/ai-rollouts',
      staff: true,
      operationId: 'listAiRollouts',
      permission: AI_ROLLOUT_READ,
      errors: [REQUEST_INVALID],
      handle: async (request) =>
        ok(
          await queries.listAiRollouts({
            purpose: request.query.get('purpose'),
            limit: request.query.get('limit'),
            after: request.query.get('after'),
          }),
        ),
    }),
    // FIX-DIAG-012: a calendar month's recorded AI provider cost beside the monthly ceiling
    // (OD-W2-12; monitored, never enforced). Sums only, so the read writes no audit row
    route({
      method: 'GET',
      path: '/manage/ai-cost',
      staff: true,
      operationId: 'getAiCost',
      permission: AI_ROLLOUT_READ,
      errors: [REQUEST_INVALID],
      handle: async (request) => {
        // only `month`, and once: a repeated key is two entries here
        const keys = [...request.query.keys()];
        if (keys.some((key) => key !== 'month') || keys.length > 1) {
          throw requestInvalid(
            [...new Set(keys)],
            keys.filter((key) => key !== 'month'),
          );
        }
        return ok(await queries.getAiCost({ month: request.query.get('month') }));
      },
    }),
    route({
      method: 'POST',
      path: '/manage/ai-rollouts',
      staff: true,
      powerAction: true,
      operationId: 'proposeAiRollout',
      permission: AI_ROLLOUT_PROPOSE,
      errors: [
        REQUEST_INVALID,
        error('DIAGNOSIS_REASON_REQUIRED'),
        error('DIAGNOSIS_AI_VERSION_NOT_FOUND'),
        error('DIAGNOSIS_AI_ROLLOUT_NOT_FOUND'),
        error('DIAGNOSIS_AI_ROLLOUT_ALREADY_PROPOSED'),
        error('DIAGNOSIS_AI_ROLLOUT_STALE'),
        error('DIAGNOSIS_AI_PROVIDER_CHANGE_NOT_A_ROLLOUT'),
        error('DIAGNOSIS_AI_MODEL_SWITCH_OWNER_APPROVAL_REQUIRED'),
        error('DIAGNOSIS_AI_ROLLOUT_NO_CHANGE'),
        error('DIAGNOSIS_AI_ROLLBACK_TARGET_INVALID'),
        error('DIAGNOSIS_WRITE_REJECTED'),
      ],
      handle: async (request) =>
        respond(
          await commands.proposeAiRollout(transactionOf(request), {
            actor: actingUser(request),
            body: request.body,
          }),
          201,
        ),
    }),
    ...(
      [
        ['approve', 'approveAiRollout', commands.approveAiRollout, true],
        ['decline', 'declineAiRollout', commands.declineAiRollout, false],
      ] as const
    ).map(([verb, operationId, command, powerAction]) =>
      route({
        method: 'POST',
        path: `/manage/ai-rollouts/:rolloutId/${verb}`,
        staff: true,
        powerAction,
        operationId,
        permission: AI_ROLLOUT_DECIDE,
        versioned: true,
        errors: [
          REQUEST_INVALID,
          VERSION_CONFLICT,
          error('DIAGNOSIS_REASON_REQUIRED'),
          error('DIAGNOSIS_AI_ROLLOUT_NOT_FOUND'),
          error('DIAGNOSIS_AI_ROLLOUT_DECIDED'),
          error('DIAGNOSIS_WRITE_REJECTED'),
          ...(verb === 'approve'
            ? [
                error('DIAGNOSIS_AI_VERSION_NOT_FOUND'),
                error('DIAGNOSIS_AI_ROLLOUT_SECOND_PERSON_REQUIRED'),
                // review M-1: both grants re-read at approval (FIX-ID-009 m-2, m-A)
                error('DIAGNOSIS_AI_ROLLOUT_APPROVER_INELIGIBLE'),
                error('DIAGNOSIS_AI_ROLLOUT_PROPOSER_INELIGIBLE'),
                error('DIAGNOSIS_AI_ROLLOUT_STALE'),
                error('DIAGNOSIS_AI_PROVIDER_CHANGE_NOT_A_ROLLOUT'),
                error('DIAGNOSIS_AI_MODEL_SWITCH_OWNER_APPROVAL_REQUIRED'),
                error('DIAGNOSIS_AI_ROLLOUT_NO_CHANGE'),
              ]
            : []),
        ],
        handle: async (request) =>
          respond(
            await command(transactionOf(request), {
              actor: actingUser(request),
              rolloutId: pathId(request, 'rolloutId', 'ai_rollout_id'),
              body: request.body,
            }),
            200,
          ),
      }),
    ),
  ];
}
