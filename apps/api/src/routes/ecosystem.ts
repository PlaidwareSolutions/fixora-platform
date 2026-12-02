import {
  ECOSYSTEM_ATTENTION_ITEM_READ,
  ECOSYSTEM_ATTENTION_ITEM_RESOLVE,
  ECOSYSTEM_ENTITLEMENT_CHANGE,
  ECOSYSTEM_ERRORS,
  ECOSYSTEM_EXTERNAL_IDENTIFIER_MAP,
  ECOSYSTEM_INTEGRATION_CONFIGURE,
  ECOSYSTEM_INTEGRATION_READ,
  ECOSYSTEM_INTEGRATION_STATE_CHANGE,
  ECOSYSTEM_PARTNER_CREATE,
  ECOSYSTEM_PARTNER_READ,
  ECOSYSTEM_RULE_ERRORS,
  type EcosystemApplication,
  type EcosystemPermission,
  INTEGRATION_APPLICATION_ERRORS,
  LIST_LIMIT,
} from '@fixora/domain-ecosystem/application';
import { VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError, type ErrorDefinition } from '@fixora/platform-errors';
import type { JsonValue } from '@fixora/shared-types';

import {
  API_PREFIX,
  type ApiRequest,
  type ApiResponse,
  type RouteDefinition,
  defineRoute,
} from '../http/router.js';
import { staffAccess } from '../http/staff-access.js';

/**
 * The Ecosystem staff routes of FIX-ECO-002 (plan sections 3, 4, 6, D-2, D-3, D-7; ADR-0011 S5;
 * ADR-0014). Every route lives under `/api/v1/manage/partners` or `/api/v1/manage/integrations`
 * (OD-W10-08 A: no partner-facing API), declares `access` with the staff session rules, authorised
 * before any transaction opens, and every mutation is a power action (a sign-in within 15 minutes;
 * OD-W10-13 A, plan D-3). Every POST is idempotent (FIX-API-003) and opts in to the bounded
 * serialization retry; every integration mutation and the entitlement revocation carry
 * `expected_version` (FIX-API-004). The actor is `request.actor`, never a body field. No response
 * carries a secret or a credential variable name: every body is a DTO the application passed
 * through `assertNoSecretDisclosure`. This module reaches Ecosystem's application entry only.
 */
export interface EcosystemRoutesOptions {
  readonly application: EcosystemApplication;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const byCode = new Map(
  [...ECOSYSTEM_ERRORS, ...ECOSYSTEM_RULE_ERRORS, ...INTEGRATION_APPLICATION_ERRORS].map(
    (definition) => [definition.code, definition],
  ),
);
function error(code: string): ErrorDefinition {
  const definition = byCode.get(code);
  if (definition === undefined) throw new TypeError(`ecosystemRoutes: no error ${code}`);
  return definition;
}
const REQUEST_INVALID = error('INTEGRATION_REQUEST_INVALID');
const IDEMPOTENCY_MISMATCH = error('INTEGRATION_IDEMPOTENCY_MISMATCH');
const WRITE_CONFLICT = error('ECOSYSTEM_WRITE_CONFLICT');
const WRITE_REJECTED = error('ECOSYSTEM_WRITE_REJECTED');
const PARTNER_NOT_FOUND = error('ECOSYSTEM_PARTNER_NOT_FOUND');
const INTEGRATION_NOT_FOUND = error('ECOSYSTEM_INTEGRATION_NOT_FOUND');
const INVALID_STATE_TRANSITION = error('ECOSYSTEM_INVALID_STATE_TRANSITION');
const PRECONDITION_NOT_MET = error('ECOSYSTEM_PRECONDITION_NOT_MET');
const PROVENANCE_INCOMPLETE = error('ECOSYSTEM_PROVENANCE_INCOMPLETE');
const ADAPTER_NOT_COMPOSED = error('INTEGRATION_ADAPTER_NOT_COMPOSED');
const ENTITLEMENT_NOT_FOUND = error('ECOSYSTEM_PARTNER_ENTITLEMENT_NOT_FOUND');
const DELIVERY_NOT_FOUND = error('ECOSYSTEM_WEBHOOK_DELIVERY_NOT_FOUND');

/**
 * The keys only the `/v2` operations publish (FIX-MGMT-009 Part 2, P2-D2): version 1's closed lists
 * end before them, and widening a list a client reads is a breaking change (section 31).
 */
const versionTwoOnly = (key: unknown): boolean => key === 'WEBHOOK_TEST';

/** The codes every write can answer. */
const WRITE = [REQUEST_INVALID, IDEMPOTENCY_MISMATCH, WRITE_CONFLICT, WRITE_REJECTED];
/** The codes every versioned integration command can answer (load, version, machine). */
const INTEGRATION_WRITE = [
  ...WRITE,
  INTEGRATION_NOT_FOUND,
  VERSION_CONFLICT,
  INVALID_STATE_TRANSITION,
  PRECONDITION_NOT_MET,
];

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
    throw new Error('an ecosystem route was reached without a registered actor');
  }
  return Object.freeze({ type: 'user', userId: actor.id });
}

function transactionOf(request: ApiRequest) {
  if (request.transaction === undefined) {
    throw new Error('an ecosystem command was reached without its request transaction');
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

/** `limit` (an integer from 1 to `LIST_LIMIT`, `LIST_LIMIT` when absent) and `after` (an id). */
function page(request: ApiRequest): { readonly limit: number; readonly after?: string } {
  const raw = request.query.get('limit');
  let limit = LIST_LIMIT;
  if (raw !== null) {
    if (!/^[0-9]{1,3}$/.test(raw)) throw requestInvalid(['limit']);
    limit = Number(raw);
    if (limit < 1 || limit > LIST_LIMIT) throw requestInvalid(['limit']);
  }
  const after = request.query.get('after') ?? undefined;
  if (after !== undefined && !UUID.test(after)) throw requestInvalid(['after']);
  return Object.freeze({ limit, ...(after === undefined ? {} : { after }) });
}

const ok = (data: unknown): ApiResponse => ({ status: 200, data: data as JsonValue });
const answered = (result: { readonly outcome: string; readonly data: unknown }): ApiResponse => ({
  status: result.outcome === 'created' ? 201 : 200,
  data: result.data as JsonValue,
});

export function ecosystemRoutes(options: EcosystemRoutesOptions): RouteDefinition[] {
  const { commands, queries } = options.application;

  function route(input: {
    readonly method: 'GET' | 'POST';
    readonly path: string;
    readonly operationId: string;
    readonly permission: EcosystemPermission;
    readonly versioned?: boolean;
    readonly errors: readonly ErrorDefinition[];
    readonly handle: (request: ApiRequest) => Promise<ApiResponse>;
  }): RouteDefinition {
    const write = input.method === 'POST';
    return defineRoute({
      method: input.method,
      path: `${API_PREFIX}/manage${input.path}`,
      operationId: input.operationId,
      auth: 'authenticated',
      ...(write
        ? {
            body: 'json' as const,
            idempotency: 'required' as const,
            serializationRetries: 2,
            ...(input.versioned === true ? { concurrency: 'expected-version' as const } : {}),
          }
        : {}),
      // D-3: the staff session rules on every route; every mutation a power action (OD-W10-13 A)
      access: staffAccess(Object.freeze({ permission: input.permission.permission }), {
        powerAction: write,
      }),
      errors: [...new Set(input.errors)],
      handle: input.handle,
    });
  }

  /** The fields every versioned integration command reads from the request. */
  const integrationInput = (request: ApiRequest) => ({
    actor: actingUser(request),
    operationId: crypto.randomUUID(),
    integrationId: pathId(request, 'integrationId', 'integration_id'),
    expectedVersion: request.expectedVersion,
  });

  /** An integration state move with an audited reason code (degrade, recover, disable). */
  const reasoned = (
    operationId: string,
    path: string,
    command: EcosystemApplication['commands']['degradeIntegration'],
  ) =>
    route({
      method: 'POST',
      path,
      operationId,
      permission: ECOSYSTEM_INTEGRATION_STATE_CHANGE,
      versioned: true,
      errors: INTEGRATION_WRITE,
      handle: async (request) => {
        const body = readBody(request.body, ['expected_version', 'reason_code']);
        return answered(
          await command(transactionOf(request), {
            ...integrationInput(request),
            reasonCode: body.reason_code,
          }),
        );
      },
    });

  return [
    // ---- partners -----------------------------------------------------------------------------
    route({
      method: 'POST',
      path: '/partners',
      operationId: 'createPartner',
      permission: ECOSYSTEM_PARTNER_CREATE,
      errors: WRITE,
      handle: async (request) => {
        const body = readBody(request.body, ['partner_key', 'display_name', 'organizations']);
        return answered(
          await commands.createPartner(transactionOf(request), {
            actor: actingUser(request),
            // the partner's id: a new one per handler run; an HTTP replay returns the stored answer
            operationId: crypto.randomUUID(),
            partnerKey: body.partner_key,
            displayName: body.display_name,
            ...(body.organizations === undefined ? {} : { organizations: body.organizations }),
          }),
        );
      },
    }),
    route({
      method: 'GET',
      path: '/partners',
      operationId: 'listPartners',
      permission: ECOSYSTEM_PARTNER_READ,
      errors: [REQUEST_INVALID],
      handle: async (request) => ok(await queries.listPartners(page(request))),
    }),
    route({
      method: 'GET',
      path: '/partners/:partnerId',
      operationId: 'getPartner',
      permission: ECOSYSTEM_PARTNER_READ,
      errors: [REQUEST_INVALID, PARTNER_NOT_FOUND],
      handle: async (request) =>
        ok(await queries.getPartner(pathId(request, 'partnerId', 'partner_id'))),
    }),
    // The entitlement routes, each with its `/v2` successor (FIX-MGMT-009 Part 2, decision P2-D2;
    // API specification section 31 and the FIX-TECH convention): version 1 publishes a closed key
    // list without `WEBHOOK_TEST`, so it is retired in place and never answers that key (its list
    // omits it, its grant refuses it, its revoke answers not found); version 2 publishes every key.
    ...[false, true].flatMap((v2) => {
      const suffix = v2 ? '/v2' : '';
      const id = (name: string) => (v2 ? `${name}V2` : name);
      return [
        route({
          method: 'GET',
          path: `/partners/:partnerId/entitlements${suffix}`,
          operationId: id('getPartnerEntitlements'),
          permission: ECOSYSTEM_PARTNER_READ,
          errors: [REQUEST_INVALID, PARTNER_NOT_FOUND],
          handle: async (request) => {
            const answer = await queries.getPartnerEntitlements(
              pathId(request, 'partnerId', 'partner_id'),
            );
            return ok(
              v2
                ? answer
                : { items: answer.items.filter((e) => !versionTwoOnly(e.entitlement_key)) },
            );
          },
        }),
        route({
          method: 'POST',
          path: `/partners/:partnerId/entitlements${suffix}`,
          operationId: id('grantPartnerEntitlement'),
          permission: ECOSYSTEM_ENTITLEMENT_CHANGE,
          errors: [...WRITE, PARTNER_NOT_FOUND],
          handle: async (request) => {
            const body = readBody(request.body, ['entitlement_key', 'reason_code']);
            if (!v2 && versionTwoOnly(body.entitlement_key))
              throw requestInvalid(['entitlement_key']);
            return answered(
              await commands.grantPartnerEntitlement(transactionOf(request), {
                actor: actingUser(request),
                operationId: crypto.randomUUID(),
                partnerId: pathId(request, 'partnerId', 'partner_id'),
                entitlementKey: body.entitlement_key,
                reasonCode: body.reason_code,
              }),
            );
          },
        }),
        route({
          method: 'POST',
          path: `/partners/:partnerId/entitlements/:entitlementId/revoke${suffix}`,
          operationId: id('revokePartnerEntitlement'),
          permission: ECOSYSTEM_ENTITLEMENT_CHANGE,
          versioned: true,
          errors: [...WRITE, VERSION_CONFLICT, PARTNER_NOT_FOUND, ENTITLEMENT_NOT_FOUND],
          handle: async (request) => {
            const body = readBody(request.body, ['expected_version', 'reason_code']);
            const partnerId = pathId(request, 'partnerId', 'partner_id');
            const entitlementId = pathId(request, 'entitlementId', 'entitlement_id');
            if (!v2) {
              // version 1 answers a version-2 key as unknown before the command runs, whatever the
              // entitlement's state or version, so no conflict tells it apart and nothing is
              // counted as revoked (review M1, M2). The key never changes, so a read before the
              // command's own transaction decides it.
              const held = await queries.getPartnerEntitlements(partnerId);
              const found = held.items.find((e) => e.id === entitlementId);
              if (found !== undefined && versionTwoOnly(found.entitlement_key)) {
                throw new AppError(ENTITLEMENT_NOT_FOUND);
              }
            }
            const result = await commands.revokePartnerEntitlement(transactionOf(request), {
              actor: actingUser(request),
              operationId: crypto.randomUUID(),
              partnerId,
              entitlementId,
              reasonCode: body.reason_code,
              expectedVersion: request.expectedVersion,
            });
            // defence in depth: should a version-2 key reach here, the refusal rolls the request's
            // transaction back, so nothing is revoked
            if (!v2 && versionTwoOnly(result.data.entitlement_key)) {
              throw new AppError(ENTITLEMENT_NOT_FOUND);
            }
            return answered(result);
          },
        }),
      ];
    }),
    route({
      method: 'POST',
      path: '/partners/:partnerId/external-identifiers',
      operationId: 'mapExternalIdentifier',
      permission: ECOSYSTEM_EXTERNAL_IDENTIFIER_MAP,
      errors: [...WRITE, PARTNER_NOT_FOUND, PROVENANCE_INCOMPLETE],
      handle: async (request) => {
        const body = readBody(request.body, [
          'external_source',
          'external_id',
          'source_version',
          'subject_type',
          'partner_organization_id',
        ]);
        return answered(
          await commands.mapExternalIdentifier(transactionOf(request), {
            actor: actingUser(request),
            operationId: crypto.randomUUID(),
            partnerId: pathId(request, 'partnerId', 'partner_id'),
            externalSource: body.external_source,
            externalId: body.external_id,
            sourceVersion: body.source_version,
            subjectType: body.subject_type,
            ...(body.partner_organization_id === undefined
              ? {}
              : { partnerOrganizationId: body.partner_organization_id }),
          }),
        );
      },
    }),
    route({
      method: 'GET',
      path: '/partners/:partnerId/external-identifiers',
      operationId: 'resolveExternalIdentifier',
      permission: ECOSYSTEM_PARTNER_READ,
      errors: [REQUEST_INVALID, error('INTEGRATION_EXTERNAL_IDENTIFIER_NOT_FOUND')],
      handle: async (request) =>
        ok(
          await queries.resolveExternalIdentifier({
            partnerId: pathId(request, 'partnerId', 'partner_id'),
            externalSource: request.query.get('external_source'),
            externalId: request.query.get('external_id'),
          }),
        ),
    }),
    route({
      method: 'GET',
      path: '/partners/:partnerId/catalog-references/:referenceId',
      operationId: 'getCatalogReference',
      permission: ECOSYSTEM_PARTNER_READ,
      errors: [REQUEST_INVALID, error('INTEGRATION_CATALOG_REFERENCE_NOT_FOUND')],
      handle: async (request) =>
        ok(
          await queries.getCatalogReference(
            pathId(request, 'partnerId', 'partner_id'),
            pathId(request, 'referenceId', 'reference_id'),
          ),
        ),
    }),

    // ---- integrations -------------------------------------------------------------------------
    route({
      method: 'GET',
      path: '/integrations',
      operationId: 'listIntegrations',
      permission: ECOSYSTEM_INTEGRATION_READ,
      errors: [REQUEST_INVALID],
      handle: async (request) => {
        const partnerId = request.query.get('partner_id') ?? undefined;
        if (partnerId !== undefined && !UUID.test(partnerId)) throw requestInvalid(['partner_id']);
        return ok(
          await queries.listIntegrations({
            ...page(request),
            ...(partnerId === undefined ? {} : { partnerId }),
          }),
        );
      },
    }),
    route({
      method: 'POST',
      path: '/integrations',
      operationId: 'createIntegration',
      permission: ECOSYSTEM_INTEGRATION_CONFIGURE,
      errors: [...WRITE, PARTNER_NOT_FOUND],
      handle: async (request) => {
        const body = readBody(request.body, ['partner_id', 'adapter_key']);
        return answered(
          await commands.createIntegration(transactionOf(request), {
            actor: actingUser(request),
            // the integration's id: a new one per handler run
            operationId: crypto.randomUUID(),
            partnerId: body.partner_id,
            adapterKey: body.adapter_key,
          }),
        );
      },
    }),
    route({
      method: 'GET',
      path: '/integrations/:integrationId',
      operationId: 'getIntegrationStatus',
      permission: ECOSYSTEM_INTEGRATION_READ,
      errors: [REQUEST_INVALID, INTEGRATION_NOT_FOUND],
      handle: async (request) =>
        ok(await queries.getIntegrationStatus(pathId(request, 'integrationId', 'integration_id'))),
    }),
    route({
      method: 'POST',
      path: '/integrations/:integrationId/configure',
      operationId: 'configureIntegration',
      permission: ECOSYSTEM_INTEGRATION_CONFIGURE,
      versioned: true,
      errors: [...INTEGRATION_WRITE, error('INTEGRATION_CREDENTIAL_REQUIRED')],
      handle: async (request) => {
        readBody(request.body, ['expected_version']);
        return answered(
          await commands.configureIntegration(transactionOf(request), integrationInput(request)),
        );
      },
    }),
    route({
      method: 'POST',
      path: '/integrations/:integrationId/test',
      operationId: 'testIntegration',
      permission: ECOSYSTEM_INTEGRATION_CONFIGURE,
      versioned: true,
      // D-6: answered 200 with the classified outcome (PASSED, REFUSED or AMBIGUOUS) in every case
      errors: [
        ...INTEGRATION_WRITE,
        error('INTEGRATION_CREDENTIAL_UNRESOLVABLE'),
        ADAPTER_NOT_COMPOSED,
      ],
      handle: async (request) => {
        readBody(request.body, ['expected_version']);
        return answered(
          await commands.testIntegration(transactionOf(request), integrationInput(request)),
        );
      },
    }),
    route({
      method: 'POST',
      path: '/integrations/:integrationId/activate',
      operationId: 'activateIntegration',
      permission: ECOSYSTEM_INTEGRATION_STATE_CHANGE,
      versioned: true,
      errors: INTEGRATION_WRITE,
      handle: async (request) => {
        readBody(request.body, ['expected_version']);
        return answered(
          await commands.activateIntegration(transactionOf(request), integrationInput(request)),
        );
      },
    }),
    reasoned('degradeIntegration', '/integrations/:integrationId/degrade', (tx, input) =>
      commands.degradeIntegration(tx, input),
    ),
    reasoned('recoverIntegration', '/integrations/:integrationId/recover', (tx, input) =>
      commands.recoverIntegration(tx, input),
    ),
    reasoned('disableIntegration', '/integrations/:integrationId/disable', (tx, input) =>
      commands.disableIntegration(tx, input),
    ),
    route({
      method: 'POST',
      path: '/integrations/:integrationId/webhook-endpoints',
      operationId: 'registerWebhookEndpoint',
      permission: ECOSYSTEM_INTEGRATION_CONFIGURE,
      versioned: true,
      errors: [...INTEGRATION_WRITE, error('INTEGRATION_ENDPOINT_REFUSED')],
      handle: async (request) => {
        const body = readBody(request.body, ['expected_version', 'url']);
        return answered(
          await commands.registerWebhookEndpoint(transactionOf(request), {
            ...integrationInput(request),
            url: body.url,
          }),
        );
      },
    }),
    route({
      method: 'POST',
      path: '/integrations/:integrationId/webhook-endpoints/:endpointId/retire',
      operationId: 'retireWebhookEndpoint',
      permission: ECOSYSTEM_INTEGRATION_CONFIGURE,
      versioned: true,
      errors: [
        ...INTEGRATION_WRITE,
        error('INTEGRATION_WEBHOOK_ENDPOINT_NOT_FOUND'),
        error('INTEGRATION_ENDPOINT_IN_USE'),
      ],
      handle: async (request) => {
        readBody(request.body, ['expected_version']);
        return answered(
          await commands.retireWebhookEndpoint(transactionOf(request), {
            ...integrationInput(request),
            endpointId: pathId(request, 'endpointId', 'endpoint_id'),
          }),
        );
      },
    }),
    route({
      method: 'POST',
      path: '/integrations/:integrationId/credential-rotations',
      operationId: 'rotateIntegrationCredential',
      permission: ECOSYSTEM_INTEGRATION_CONFIGURE,
      versioned: true,
      errors: [
        ...INTEGRATION_WRITE,
        error('INTEGRATION_CREDENTIAL_REQUIRED'),
        error('INTEGRATION_CREDENTIAL_UNRESOLVABLE'),
        error('INTEGRATION_WEBHOOK_ENDPOINT_NOT_FOUND'),
        error('INTEGRATION_ENDPOINT_IN_USE'),
        error('ECOSYSTEM_CREDENTIAL_REFERENCE_NOT_FOUND'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, ['expected_version', 'add', 'retire_reference_id']);
        return answered(
          await commands.rotateIntegrationCredential(transactionOf(request), {
            ...integrationInput(request),
            ...(body.add === undefined ? {} : { add: body.add }),
            ...(body.retire_reference_id === undefined
              ? {}
              : { retireReferenceId: body.retire_reference_id }),
          }),
        );
      },
    }),
    route({
      method: 'POST',
      path: '/integrations/:integrationId/catalog-syncs',
      operationId: 'syncExternalCatalog',
      permission: ECOSYSTEM_INTEGRATION_CONFIGURE,
      errors: [
        ...WRITE,
        INTEGRATION_NOT_FOUND,
        PROVENANCE_INCOMPLETE,
        ADAPTER_NOT_COMPOSED,
        error('ECOSYSTEM_INBOUND_NOT_ACCEPTED'),
        error('INTEGRATION_PARTNER_UNAVAILABLE'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, ['external_source']);
        return answered(
          await commands.syncExternalCatalog(transactionOf(request), {
            actor: actingUser(request),
            operationId: crypto.randomUUID(),
            integrationId: pathId(request, 'integrationId', 'integration_id'),
            externalSource: body.external_source,
          }),
        );
      },
    }),
    // FIX-MGMT-009 Part 2 (the FIX-ECO-004 D-5 hand-off): the only producer of `WEBHOOK_TEST`. It
    // moves no integration version, so it is not versioned (as the catalogue sync, D-7).
    route({
      method: 'POST',
      path: '/integrations/:integrationId/test-deliveries',
      operationId: 'sendTestDelivery',
      permission: ECOSYSTEM_INTEGRATION_CONFIGURE,
      errors: [
        ...WRITE,
        INTEGRATION_NOT_FOUND,
        error('INTEGRATION_WEBHOOK_ENDPOINT_NOT_FOUND'),
        error('ECOSYSTEM_DELIVERY_NOT_PERMITTED'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, ['webhook_endpoint_id']);
        return answered(
          await commands.sendTestDelivery(transactionOf(request), {
            actor: actingUser(request),
            integrationId: pathId(request, 'integrationId', 'integration_id'),
            webhookEndpointId: body.webhook_endpoint_id,
          }),
        );
      },
    }),
    // `getWebhookDelivery` is retired in place for `getWebhookDeliveryV2` (P2-D2): version 1 never
    // answers a `WEBHOOK_TEST` delivery (its closed event list lacks the key)
    ...[false, true].map((v2) =>
      route({
        method: 'GET',
        path: `/integrations/:integrationId/webhook-deliveries/:deliveryId${v2 ? '/v2' : ''}`,
        operationId: v2 ? 'getWebhookDeliveryV2' : 'getWebhookDelivery',
        permission: ECOSYSTEM_INTEGRATION_READ,
        errors: [REQUEST_INVALID, DELIVERY_NOT_FOUND],
        handle: async (request) => {
          const delivery = await queries.getWebhookDelivery(
            pathId(request, 'integrationId', 'integration_id'),
            pathId(request, 'deliveryId', 'delivery_id'),
          );
          if (!v2 && versionTwoOnly(delivery.event_type)) throw new AppError(DELIVERY_NOT_FOUND);
          return ok(delivery);
        },
      }),
    ),

    // ---- the OD-W10-14 fallback (FIX-ECO-005 plan section 4, D-1 to D-8) -----------------------
    // The literal `attention-items` segment is matched before `:integrationId` (the router's most
    // specific pattern first).
    route({
      method: 'GET',
      path: '/integrations/attention-items',
      operationId: 'listAttentionItems',
      permission: ECOSYSTEM_ATTENTION_ITEM_READ,
      errors: [REQUEST_INVALID],
      handle: async (request) => {
        const state = request.query.get('state') ?? undefined;
        if (state !== undefined && state !== 'OPEN' && state !== 'RESOLVED') {
          throw requestInvalid(['state']);
        }
        return ok(
          await queries.listAttentionItems({
            ...page(request),
            ...(state === undefined ? {} : { state }),
          }),
        );
      },
    }),
    route({
      method: 'POST',
      path: '/integrations/attention-items/:attentionItemId/resolve',
      operationId: 'resolveAttentionItem',
      permission: ECOSYSTEM_ATTENTION_ITEM_RESOLVE,
      errors: [
        ...WRITE,
        error('ECOSYSTEM_ATTENTION_ITEM_NOT_FOUND'),
        error('ECOSYSTEM_ATTENTION_ITEM_RESOLVED'),
      ],
      handle: async (request) => {
        const body = readBody(request.body, ['resolution_code']);
        return answered(
          await commands.resolveAttentionItem(transactionOf(request), {
            actor: actingUser(request),
            attentionItemId: pathId(request, 'attentionItemId', 'attention_item_id'),
            resolutionCode: body.resolution_code,
          }),
        );
      },
    }),
  ];
}
