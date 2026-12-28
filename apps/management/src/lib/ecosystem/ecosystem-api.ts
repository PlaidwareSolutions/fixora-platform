import type {
  AttentionItemResponse,
  EntitlementV2Response,
  IntegrationStatusResponse,
  IntegrationSummary,
  IntegrationTestResponse,
  PartnerResponse,
  PartnerSummary,
  WebhookDeliveryV2Response,
} from '@fixora/api-client';
import { refusedWith } from '@fixora/staff-shell';

import {
  type CommandDeps,
  type CommandResult,
  keyed,
  readWith,
  submit,
  submitRepeatable,
} from '../commands/command-api';
import type { EntitlementKey } from './entitlements';
import { type EcosystemRefusal, ecosystemRefusalOf } from './refusals';

export type { EntitlementKey } from './entitlements';

/**
 * Every call the partners screen makes (FIX-MGMT-009 D-2): the Ecosystem staff routes of FIX-ECO-002
 * and FIX-ECO-005 under `/api/v1/manage/`, through the shared command layer. Every mutation is a
 * staff power action (FIX-ECO-002 D-3, `POWER_ACTIONS` in `apps/api/src/staff-routes.test.ts`): the
 * server refuses it without a sign-in from the last 15 minutes and the screen answers with the
 * step-up, then the same request with the same key. No call sends or receives a secret: a credential
 * is a Railway variable name (OD-W10-06 A), and no response carries one (D-6).
 */

export type EcosystemResult<T> = CommandResult<T, EcosystemRefusal>;

/** The draft scope of the partners screen: every key and field of it starts with this. */
export const PARTNERS_SCOPE = 'partners';

/** The contract's largest page; the screen follows `next_after` up to this many pages. */
const PAGE = 50;
const MAX_PAGES = 20;

/** Every page of a list, or the first refusal. */
async function allPages<T>(
  page: (
    after: string | undefined,
  ) => Promise<
    EcosystemResult<{ readonly items: readonly T[]; readonly next_after: string | null }>
  >,
): Promise<EcosystemResult<readonly T[]>> {
  const items: T[] = [];
  let after: string | undefined;
  for (let n = 0; n < MAX_PAGES; n += 1) {
    const answer = await page(after);
    if (!answer.ok) return answer;
    items.push(...answer.data.items);
    if (answer.data.next_after === null) break;
    after = answer.data.next_after;
  }
  return { ok: true, data: items, replayed: false };
}

const query = (after: string | undefined) => ({
  limit: PAGE,
  ...(after === undefined ? {} : { after }),
});

export interface Overview {
  readonly partners: readonly PartnerSummary[];
  /** `undefined` when the person's list does not hold the integration read key. */
  readonly integrations: readonly IntegrationSummary[] | undefined;
  /** `undefined` when the person's list does not hold the attention-item read key. */
  readonly attention: readonly AttentionItemResponse[] | undefined;
}

/** What the screen reads, chosen by the keys the server's list holds (presentation only). */
export interface OverviewScope {
  readonly integrations: boolean;
  readonly attention: boolean;
}

export async function readOverview(
  deps: CommandDeps,
  scope: OverviewScope,
): Promise<EcosystemResult<Overview>> {
  const partners = await allPages((after) =>
    readWith(deps, ecosystemRefusalOf, (correlationId) =>
      deps.api.call('listPartners', { query: query(after), correlationId }),
    ),
  );
  if (!partners.ok) return partners;
  let integrations: readonly IntegrationSummary[] | undefined;
  if (scope.integrations) {
    const answer = await allPages((after) =>
      readWith(deps, ecosystemRefusalOf, (correlationId) =>
        deps.api.call('listIntegrations', { query: query(after), correlationId }),
      ),
    );
    if (!answer.ok) return answer;
    integrations = answer.data;
  }
  let attention: readonly AttentionItemResponse[] | undefined;
  if (scope.attention) {
    const answer = await allPages((after) =>
      readWith(deps, ecosystemRefusalOf, (correlationId) =>
        deps.api.call('listAttentionItems', {
          query: { state: 'OPEN' as const, ...query(after) },
          correlationId,
        }),
      ),
    );
    if (!answer.ok) return answer;
    attention = answer.data;
  }
  return {
    ok: true,
    data: { partners: partners.data, integrations, attention },
    replayed: false,
  };
}

export interface PartnerDetail {
  readonly entitlements: readonly EntitlementV2Response[];
  /** Each of the partner's integrations as `getIntegrationStatus` answers, in the order asked. */
  readonly statuses: readonly IntegrationStatusResponse[];
}

export async function readPartnerDetail(
  deps: CommandDeps,
  partnerId: string,
  integrationIds: readonly string[],
): Promise<EcosystemResult<PartnerDetail>> {
  const entitlements = await readWith(deps, ecosystemRefusalOf, (correlationId) =>
    deps.api.call('getPartnerEntitlementsV2', { params: { partnerId }, correlationId }),
  );
  if (!entitlements.ok) return entitlements;
  const statuses: IntegrationStatusResponse[] = [];
  for (const integrationId of integrationIds) {
    const status = await readWith(deps, ecosystemRefusalOf, (correlationId) =>
      deps.api.call('getIntegrationStatus', { params: { integrationId }, correlationId }),
    );
    if (!status.ok) return status;
    statuses.push(status.data);
  }
  return {
    ok: true,
    data: { entitlements: entitlements.data.items, statuses },
    replayed: false,
  };
}

// Partners -----------------------------------------------------------------------------------------

export function createPartner(
  deps: CommandDeps,
  partnerKey: string,
  displayName: string,
): Promise<EcosystemResult<PartnerResponse>> {
  const body = { partner_key: partnerKey, display_name: displayName };
  return submit(deps, ecosystemRefusalOf, `${PARTNERS_SCOPE}:create-partner`, body, (intent) =>
    deps.api.call('createPartner', { body, ...keyed(intent) }),
  );
}

export function grantEntitlement(
  deps: CommandDeps,
  partnerId: string,
  entitlementKey: EntitlementKey,
  reasonCode: string,
): Promise<EcosystemResult<EntitlementV2Response>> {
  const body = { entitlement_key: entitlementKey, reason_code: reasonCode };
  return submitRepeatable(
    deps,
    ecosystemRefusalOf,
    refusedWith('ECOSYSTEM_WRITE_CONFLICT'),
    `${PARTNERS_SCOPE}:grant:${partnerId}`,
    entitlementKey,
    body,
    (intent) =>
      deps.api.call('grantPartnerEntitlementV2', { params: { partnerId }, body, ...keyed(intent) }),
  );
}

export function revokeEntitlement(
  deps: CommandDeps,
  entitlement: Pick<EntitlementV2Response, 'id' | 'partner_id' | 'version'>,
  reasonCode: string,
): Promise<EcosystemResult<EntitlementV2Response>> {
  const body = { expected_version: entitlement.version, reason_code: reasonCode };
  return submit(
    deps,
    ecosystemRefusalOf,
    `${PARTNERS_SCOPE}:revoke:${entitlement.id}`,
    body,
    (intent) =>
      deps.api.call('revokePartnerEntitlementV2', {
        params: { partnerId: entitlement.partner_id, entitlementId: entitlement.id },
        body,
        ...keyed(intent),
      }),
  );
}

// Integrations -------------------------------------------------------------------------------------

export function createIntegration(
  deps: CommandDeps,
  partnerId: string,
  adapterKey: string,
): Promise<EcosystemResult<IntegrationStatusResponse>> {
  const body = { partner_id: partnerId, adapter_key: adapterKey };
  return submit(
    deps,
    ecosystemRefusalOf,
    `${PARTNERS_SCOPE}:create-integration:${partnerId}`,
    body,
    (intent) => deps.api.call('createIntegration', { body, ...keyed(intent) }),
  );
}

type Versioned = Pick<IntegrationSummary, 'id' | 'version'>;

export function configureIntegration(
  deps: CommandDeps,
  integration: Versioned,
): Promise<EcosystemResult<IntegrationStatusResponse>> {
  const body = { expected_version: integration.version };
  const integrationId = integration.id;
  return submit(
    deps,
    ecosystemRefusalOf,
    `${PARTNERS_SCOPE}:configure:${integrationId}`,
    body,
    (intent) =>
      deps.api.call('configureIntegration', { params: { integrationId }, body, ...keyed(intent) }),
  );
}

export function activateIntegration(
  deps: CommandDeps,
  integration: Versioned,
): Promise<EcosystemResult<IntegrationStatusResponse>> {
  const body = { expected_version: integration.version };
  const integrationId = integration.id;
  return submit(
    deps,
    ecosystemRefusalOf,
    `${PARTNERS_SCOPE}:activate:${integrationId}`,
    body,
    (intent) =>
      deps.api.call('activateIntegration', { params: { integrationId }, body, ...keyed(intent) }),
  );
}

export function testIntegration(
  deps: CommandDeps,
  integration: Versioned,
): Promise<EcosystemResult<IntegrationTestResponse>> {
  const body = { expected_version: integration.version };
  const integrationId = integration.id;
  return submit(
    deps,
    ecosystemRefusalOf,
    `${PARTNERS_SCOPE}:test:${integrationId}`,
    body,
    (intent) =>
      deps.api.call('testIntegration', { params: { integrationId }, body, ...keyed(intent) }),
  );
}

export type ReasonedMove = 'degrade' | 'recover' | 'disable';

export function reasonedMove(
  deps: CommandDeps,
  move: ReasonedMove,
  integration: Versioned,
  reasonCode: string,
): Promise<EcosystemResult<IntegrationStatusResponse>> {
  const body = { expected_version: integration.version, reason_code: reasonCode };
  const integrationId = integration.id;
  const scope = `${PARTNERS_SCOPE}:${move}:${integrationId}`;
  return submit(deps, ecosystemRefusalOf, scope, body, (intent) => {
    const args = { params: { integrationId }, body, ...keyed(intent) };
    if (move === 'degrade') return deps.api.call('degradeIntegration', args);
    if (move === 'recover') return deps.api.call('recoverIntegration', args);
    return deps.api.call('disableIntegration', args);
  });
}

/** An endpoint whose outcome is not known is sent again as it was, so it is never added twice. */
export function registerEndpoint(
  deps: CommandDeps,
  integration: Versioned,
  url: string,
): Promise<EcosystemResult<IntegrationStatusResponse>> {
  const integrationId = integration.id;
  const scope = `${PARTNERS_SCOPE}:register-endpoint:${integrationId}`;
  const body = deps.drafts.openBody(scope, { expected_version: integration.version, url });
  return submit(deps, ecosystemRefusalOf, scope, body, (intent) =>
    deps.api.call('registerWebhookEndpoint', {
      params: { integrationId },
      body,
      ...keyed(intent),
    }),
  );
}

export function retireEndpoint(
  deps: CommandDeps,
  integration: Versioned,
  endpointId: string,
): Promise<EcosystemResult<IntegrationStatusResponse>> {
  const body = { expected_version: integration.version };
  const integrationId = integration.id;
  return submit(
    deps,
    ecosystemRefusalOf,
    `${PARTNERS_SCOPE}:retire-endpoint:${endpointId}`,
    body,
    (intent) =>
      deps.api.call('retireWebhookEndpoint', {
        params: { integrationId, endpointId },
        body,
        ...keyed(intent),
      }),
  );
}

/**
 * `sendTestDelivery` (FIX-MGMT-009 Part 2): one signed `WEBHOOK_TEST` delivery to one unretired
 * endpoint, queued for the integration lane. The server refuses it unless the integration operates
 * and the partner holds a current `WEBHOOK_TEST` entitlement; it moves no version, so none is sent.
 */
export function sendTestDelivery(
  deps: CommandDeps,
  integrationId: string,
  endpointId: string,
): Promise<EcosystemResult<WebhookDeliveryV2Response>> {
  const body = { webhook_endpoint_id: endpointId };
  return submit(
    deps,
    ecosystemRefusalOf,
    `${PARTNERS_SCOPE}:test-delivery:${endpointId}`,
    body,
    (intent) =>
      deps.api.call('sendTestDelivery', {
        params: { integrationId },
        body,
        ...keyed(intent),
      }),
  );
}

export type CredentialPurpose = 'OUTBOUND_SIGNING' | 'INBOUND_VERIFICATION';

export interface Rotation {
  /** A reference to add: its purpose, the endpoint it signs for, and the variable's name. */
  readonly add?:
    | {
        readonly purpose: CredentialPurpose;
        readonly webhookEndpointId: string | null;
        readonly variableName: string;
      }
    | undefined;
  /** A reference to retire. */
  readonly retireReferenceId?: string | undefined;
}

/**
 * `rotateIntegrationCredential`: add a reference, retire one, or both. Only the variable's name is
 * sent (OD-W10-06 A); the secret value is never typed, held or sent by this screen.
 */
export function rotateCredential(
  deps: CommandDeps,
  integration: Versioned,
  rotation: Rotation,
): Promise<EcosystemResult<IntegrationStatusResponse>> {
  const body = {
    expected_version: integration.version,
    ...(rotation.add === undefined
      ? {}
      : {
          add: {
            purpose: rotation.add.purpose,
            ...(rotation.add.purpose === 'OUTBOUND_SIGNING'
              ? { webhook_endpoint_id: rotation.add.webhookEndpointId }
              : {}),
            variable_name: rotation.add.variableName,
          },
        }),
    ...(rotation.retireReferenceId === undefined
      ? {}
      : { retire_reference_id: rotation.retireReferenceId }),
  };
  const integrationId = integration.id;
  return submit(
    deps,
    ecosystemRefusalOf,
    `${PARTNERS_SCOPE}:rotate:${integrationId}`,
    body,
    (intent) =>
      deps.api.call('rotateIntegrationCredential', {
        params: { integrationId },
        body,
        ...keyed(intent),
      }),
  );
}

// Items needing a person ---------------------------------------------------------------------------

export function resolveAttentionItem(
  deps: CommandDeps,
  attentionItemId: string,
  resolutionCode: string,
): Promise<EcosystemResult<AttentionItemResponse>> {
  const body = { resolution_code: resolutionCode };
  return submit(
    deps,
    ecosystemRefusalOf,
    `${PARTNERS_SCOPE}:resolve:${attentionItemId}`,
    body,
    (intent) =>
      deps.api.call('resolveAttentionItem', {
        params: { attentionItemId },
        body,
        ...keyed(intent),
      }),
  );
}
