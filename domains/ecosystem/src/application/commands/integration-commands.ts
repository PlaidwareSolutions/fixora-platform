import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { type CatalogPage, checkEndpoint } from '@fixora/platform-integrations';

import type { CredentialReference, Integration } from '../../domain/aggregates/model.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import {
  ECOSYSTEM_INTEGRATION_NOT_FOUND,
  ECOSYSTEM_PARTNER_NOT_FOUND,
} from '../../domain/errors/ecosystem-errors.js';
import {
  INTEGRATION_CREDENTIAL_REQUIRED,
  INTEGRATION_CREDENTIAL_UNRESOLVABLE,
  INTEGRATION_ENDPOINT_IN_USE,
  INTEGRATION_ENDPOINT_REFUSED,
  INTEGRATION_WEBHOOK_ENDPOINT_NOT_FOUND,
} from '../../domain/errors/integration-errors.js';
import {
  type IntegrationMove,
  activateIntegration,
  configureIntegration,
  degradeIntegration,
  disableIntegration,
  failIntegrationTest,
  recoverIntegration,
  startIntegrationTest,
} from '../../domain/state-machines/integration-operations.js';
import {
  assertExternalProvenance,
  assertInboundAccepted,
  isOperatingIntegration,
} from '../../domain/state-machines/invariant-rules.js';
import {
  isCode,
  isEndpointUrl,
  isLabel,
  isRecord,
  isUuid,
  isVariableName,
} from '../../domain/value-objects/checks.js';
import {
  type CredentialPurpose,
  type IntegrationTestOutcome,
  isCredentialPurpose,
} from '../../domain/value-objects/vocabulary.js';
import {
  type CatalogSyncDto,
  type IntegrationStatusDto,
  type IntegrationTestDto,
  toIntegrationStatusDto,
  toIntegrationSummaryDto,
} from '../queries/dto.js';
import { adapterOf, fetchCatalogPage, probeConnection } from './partner-calls.js';
import {
  type CommandActor,
  type CommandResult,
  type EcosystemRuntime,
  type UserActor,
  auditChange,
  claimOperation,
  creationRecord,
  frozen,
  handOver,
  isResolvable,
  observed,
  readId,
  requestInvalid,
  requireExpectedVersion,
  userActor,
} from './runtime.js';

/**
 * The integration staff commands of FIX-ECO-002 (plan sections 3, D-5 to D-10, D-14). Every state
 * move goes through a FIX-ECO-003 operation and saves its minted change under the version the
 * command read; every child write passes that version. Every command answers the integration's
 * status as `GetIntegrationStatus` shows it (never a variable name, plan D-9).
 */

async function loadIntegration(
  runtime: EcosystemRuntime,
  tx: Transaction,
  id: string,
): Promise<Integration> {
  const integration = await runtime.integrations.loadIntegration(tx, id);
  if (integration === undefined) throw new AppError(ECOSYSTEM_INTEGRATION_NOT_FOUND);
  return integration;
}

async function statusOf(
  runtime: EcosystemRuntime,
  tx: Transaction,
  id: string,
): Promise<IntegrationStatusDto> {
  const integration = await loadIntegration(runtime, tx, id);
  return toIntegrationStatusDto(
    integration,
    await runtime.integrations.listWebhookEndpoints(tx, id),
    await runtime.integrations.listCredentialReferences(tx, id),
  );
}

const unretired = (references: readonly CredentialReference[]) =>
  references.filter((r) => r.retiredAt === null);

/** The fields every integration command shares: the integration, its version and the operation id. */
interface IntegrationCommandInput {
  readonly actor: unknown;
  readonly operationId: unknown;
  readonly integrationId: unknown;
  readonly expectedVersion: unknown;
}

/**
 * The shared frame: load, compare the version, claim the operation id (a replay answers the status
 * unchanged), then run `work` with the integration as read.
 */
async function integrationCommand(
  runtime: EcosystemRuntime,
  tx: Transaction,
  name: string,
  input: IntegrationCommandInput,
  work: (integration: Integration, actor: UserActor) => Promise<'changed' | 'unchanged'>,
  beforeClaim?: (integration: Integration) => Promise<void>,
): Promise<CommandResult<IntegrationStatusDto>> {
  const actor = userActor(input.actor, name);
  const id = readId(input.integrationId, 'integration_id');
  return observed(runtime, name, { type: 'Integration', id }, async () => {
    const integration = await loadIntegration(runtime, tx, id);
    requireExpectedVersion(integration.version, input.expectedVersion);
    if (beforeClaim !== undefined) await beforeClaim(integration);
    const aggregate = { type: 'Integration' as const, id };
    if (!(await claimOperation(runtime, tx, aggregate, input.operationId, name))) {
      return frozen('unchanged', id, await statusOf(runtime, tx, id));
    }
    const outcome = await work(integration, actor);
    return frozen(outcome, id, await statusOf(runtime, tx, id));
  });
}

/** Saves one move, hands its record to the sink and audits it (the state machine's commands). */
async function applyMove(
  runtime: EcosystemRuntime,
  tx: Transaction,
  input: {
    readonly name: string;
    readonly action: string;
    readonly actor: UserActor;
    readonly integration: Integration;
    readonly move: IntegrationMove;
    readonly extra?: Readonly<Record<string, string>>;
  },
): Promise<Integration> {
  const saved = await runtime.integrations.saveIntegrationState(tx, input.move.change);
  await handOver(runtime, tx, input.name, [input.move.transition], input.actor);
  await auditChange(runtime, tx, {
    actor: input.actor,
    action: input.action,
    resource: { type: 'integration', id: saved.id },
    before: { state: input.integration.state, version: input.integration.version },
    after: { state: saved.state, version: saved.version, ...(input.extra ?? {}) },
  });
  return saved;
}

// CreateIntegration -------------------------------------------------------------------------------

export interface CreateIntegrationInput {
  readonly actor: unknown;
  /** The integration's id: a fresh one per handler run (plan D-7). */
  readonly operationId: unknown;
  readonly partnerId: unknown;
  readonly adapterKey: unknown;
}

/** A `DRAFT` integration of a partner through a named adapter (plan D-4). */
export function createIntegrationCommand(
  runtime: EcosystemRuntime,
  tx: Transaction,
  input: CreateIntegrationInput,
): Promise<CommandResult<IntegrationStatusDto>> {
  const name = 'CreateIntegration';
  const actor = userActor(input.actor, name);
  const id = readId(input.operationId, 'operation_id');
  return observed(runtime, name, { type: 'Integration', id }, async () => {
    const invalid: string[] = [];
    if (!isUuid(input.partnerId)) invalid.push('partner_id');
    if (!isLabel(input.adapterKey)) invalid.push('adapter_key');
    if (invalid.length > 0) throw requestInvalid(invalid);
    const partnerId = input.partnerId as string;
    if ((await runtime.partners.loadPartner(tx, partnerId)) === undefined) {
      throw new AppError(ECOSYSTEM_PARTNER_NOT_FOUND);
    }
    if (!(await claimOperation(runtime, tx, { type: 'Integration', id }, id, name))) {
      return frozen('unchanged', id, await statusOf(runtime, tx, id));
    }
    const integration = await runtime.integrations.createIntegration(tx, {
      id,
      partnerId,
      adapterKey: input.adapterKey as string,
    });
    await handOver(
      runtime,
      tx,
      name,
      [creationRecord('Integration', 'createIntegration', id)],
      actor,
    );
    await auditChange(runtime, tx, {
      actor,
      action: 'ecosystem.integration.created',
      resource: { type: 'integration', id },
      before: null,
      after: {
        partner_id: partnerId,
        adapter_key: integration.adapterKey,
        state: integration.state,
        version: integration.version,
      },
    });
    return frozen('created', id, await statusOf(runtime, tx, id));
  });
}

// ConfigureIntegration ----------------------------------------------------------------------------

/** `DRAFT`, `FAILED` or `DISABLED` to `CONFIGURED`; needs one unretired credential reference. */
export function configureIntegrationCommand(
  runtime: EcosystemRuntime,
  tx: Transaction,
  input: IntegrationCommandInput,
): Promise<CommandResult<IntegrationStatusDto>> {
  const name = 'ConfigureIntegration';
  return integrationCommand(runtime, tx, name, input, async (integration, actor) => {
    const move = configureIntegration(integration);
    const references = unretired(
      await runtime.integrations.listCredentialReferences(tx, integration.id),
    );
    if (references.length === 0) throw new AppError(INTEGRATION_CREDENTIAL_REQUIRED);
    await applyMove(runtime, tx, {
      name,
      action: 'ecosystem.integration.configured',
      actor,
      integration,
      move,
    });
    return 'changed';
  });
}

// TestIntegration ---------------------------------------------------------------------------------

/**
 * The connection test (plan D-5, D-6): `CONFIGURED` or `FAILED` (the retest) to `TESTING`, and on any
 * answer but a pass on to `FAILED`, with the outcome stored. Before any row is written: the move must
 * be legal, every unretired reference must resolve (OD-W10-06 placeholder), the adapter must be
 * composed, and the partner is asked through the port. An ambiguous answer is recorded `AMBIGUOUS`
 * and fails the test; it never activates.
 */
export function testIntegrationCommand(
  runtime: EcosystemRuntime,
  tx: Transaction,
  input: IntegrationCommandInput,
): Promise<CommandResult<IntegrationTestDto>> {
  const name = 'TestIntegration';
  const actor = userActor(input.actor, name);
  const id = readId(input.integrationId, 'integration_id');
  return observed(runtime, name, { type: 'Integration', id }, async () => {
    const integration = await loadIntegration(runtime, tx, id);
    requireExpectedVersion(integration.version, input.expectedVersion);
    // legality first: an illegal move is refused before any partner call
    startIntegrationTest(integration);
    const references = unretired(await runtime.integrations.listCredentialReferences(tx, id));
    if (references.length === 0) throw new AppError(INTEGRATION_CREDENTIAL_REQUIRED);
    if (!references.every((reference) => isResolvable(runtime, reference))) {
      throw new AppError(INTEGRATION_CREDENTIAL_UNRESOLVABLE);
    }
    const adapter = adapterOf(runtime, integration.adapterKey);
    const outcome: IntegrationTestOutcome = await probeConnection(runtime, adapter);
    const aggregate = { type: 'Integration' as const, id };
    if (!(await claimOperation(runtime, tx, aggregate, input.operationId, name))) {
      const now = await loadIntegration(runtime, tx, id);
      return frozen('unchanged', id, {
        outcome: now.lastTestOutcome ?? outcome,
        integration: toIntegrationSummaryDto(now),
      });
    }
    const start = startIntegrationTest(integration);
    let current = await runtime.integrations.saveIntegrationState(tx, start.change);
    const records = [start.transition];
    if (outcome !== 'PASSED') {
      // the answer is not a pass: REFUSED and AMBIGUOUS both fail the test (FIX-ECO-003 D-5)
      const failed = failIntegrationTest(current, { healthy: false });
      current = await runtime.integrations.saveIntegrationState(tx, failed.change);
      records.push(failed.transition);
    }
    current = await runtime.integrations.recordIntegrationTest(tx, id, current.version, {
      outcome,
      testedAt: runtime.clock(),
    });
    await handOver(runtime, tx, name, records, actor);
    await auditChange(runtime, tx, {
      actor,
      action: 'ecosystem.integration.tested',
      resource: { type: 'integration', id },
      before: { state: integration.state, version: integration.version },
      after: { state: current.state, version: current.version, test_outcome: outcome },
    });
    return frozen('changed', id, { outcome, integration: toIntegrationSummaryDto(current) });
  });
}

// ActivateIntegration -----------------------------------------------------------------------------

/** `TESTING -> ACTIVE` only on the stored pass of the last test (plan D-5). */
export function activateIntegrationCommand(
  runtime: EcosystemRuntime,
  tx: Transaction,
  input: IntegrationCommandInput,
): Promise<CommandResult<IntegrationStatusDto>> {
  const name = 'ActivateIntegration';
  return integrationCommand(runtime, tx, name, input, async (integration, actor) => {
    const move = activateIntegration(integration, {
      healthy: integration.lastTestOutcome === 'PASSED',
    });
    await applyMove(runtime, tx, {
      name,
      action: 'ecosystem.integration.activated',
      actor,
      integration,
      move,
    });
    return 'changed';
  });
}

// DegradeIntegration, RecoverIntegration, DisableIntegration --------------------------------------

export interface ReasonedIntegrationInput extends IntegrationCommandInput {
  /** An opaque upper-case code, audited; no list is seeded. */
  readonly reasonCode: unknown;
}

function staffMove(
  runtime: EcosystemRuntime,
  tx: Transaction,
  input: ReasonedIntegrationInput,
  name: string,
  action: string,
  operation: (integration: Integration) => IntegrationMove,
): Promise<CommandResult<IntegrationStatusDto>> {
  if (!isCode(input.reasonCode)) return Promise.reject(requestInvalid(['reason_code']));
  return integrationCommand(runtime, tx, name, input, async (integration, actor) => {
    await applyMove(runtime, tx, {
      name,
      action,
      actor,
      integration,
      move: operation(integration),
      extra: { reason_code: input.reasonCode as string },
    });
    return 'changed';
  });
}

/** `ACTIVE -> DEGRADED` by a staff member (OD-W10-11 A: no automatic move exists). */
export const degradeIntegrationCommand = (
  runtime: EcosystemRuntime,
  tx: Transaction,
  input: ReasonedIntegrationInput,
) =>
  staffMove(runtime, tx, input, 'DegradeIntegration', 'ecosystem.integration.degraded', (i) =>
    degradeIntegration(i, { kind: 'STAFF' }),
  );

/** `DEGRADED -> ACTIVE` by a staff member. */
export const recoverIntegrationCommand = (
  runtime: EcosystemRuntime,
  tx: Transaction,
  input: ReasonedIntegrationInput,
) =>
  staffMove(runtime, tx, input, 'RecoverIntegration', 'ecosystem.integration.recovered', (i) =>
    recoverIntegration(i, { kind: 'STAFF' }),
  );

/** `ACTIVE` or `DEGRADED` to `DISABLED` by a staff member only. */
export const disableIntegrationCommand = (
  runtime: EcosystemRuntime,
  tx: Transaction,
  input: ReasonedIntegrationInput,
) =>
  staffMove(runtime, tx, input, 'DisableIntegration', 'ecosystem.integration.disabled', (i) =>
    disableIntegration(i, { kind: 'STAFF' }),
  );

// RegisterWebhookEndpoint, RetireWebhookEndpoint --------------------------------------------------

export interface RegisterEndpointInput extends IntegrationCommandInput {
  readonly url: unknown;
}

/**
 * Registers a destination (OD-W10-09 A: staff only): the storage shape, then FIX-ECO-006's
 * destination guard (plan D-10), then a child write under the version. The address is never
 * audited or logged.
 */
export function registerWebhookEndpointCommand(
  runtime: EcosystemRuntime,
  tx: Transaction,
  input: RegisterEndpointInput,
): Promise<CommandResult<IntegrationStatusDto>> {
  const name = 'RegisterWebhookEndpoint';
  if (!isEndpointUrl(input.url)) return Promise.reject(requestInvalid(['url']));
  const url = input.url;
  return integrationCommand(
    runtime,
    tx,
    name,
    input,
    async (integration, actor) => {
      const { value, integrationVersion } = await runtime.integrations.registerWebhookEndpoint(
        tx,
        integration.id,
        integration.version,
        { url },
      );
      await auditChange(runtime, tx, {
        actor,
        action: 'ecosystem.webhook-endpoint.registered',
        resource: { type: 'integration', id: integration.id },
        before: { version: integration.version },
        after: { version: integrationVersion, webhook_endpoint_id: value.id },
      });
      return 'changed';
    },
    async () => {
      // the guard resolves the name: an effect before any row is written (ADR-0011 S3)
      const verdict = await checkEndpoint(url, runtime.resolveDestination);
      if (!verdict.ok) {
        throw new AppError(INTEGRATION_ENDPOINT_REFUSED, { details: { reason: verdict.refusal } });
      }
    },
  );
}

export interface RetireEndpointInput extends IntegrationCommandInput {
  readonly endpointId: unknown;
}

/** Retires an endpoint once (plan D-14); refused while an unretired outbound reference names it. */
export function retireWebhookEndpointCommand(
  runtime: EcosystemRuntime,
  tx: Transaction,
  input: RetireEndpointInput,
): Promise<CommandResult<IntegrationStatusDto>> {
  const name = 'RetireWebhookEndpoint';
  if (!isUuid(input.endpointId)) return Promise.reject(requestInvalid(['endpoint_id']));
  const endpointId = input.endpointId;
  return integrationCommand(runtime, tx, name, input, async (integration, actor) => {
    const endpoint = (await runtime.integrations.listWebhookEndpoints(tx, integration.id)).find(
      (e) => e.id === endpointId,
    );
    if (endpoint === undefined) throw new AppError(INTEGRATION_WEBHOOK_ENDPOINT_NOT_FOUND);
    const inUse = unretired(
      await runtime.integrations.listCredentialReferences(tx, integration.id),
    ).some((r) => r.webhookEndpointId === endpointId);
    if (endpoint.retiredAt !== null || inUse) throw new AppError(INTEGRATION_ENDPOINT_IN_USE);
    const { integrationVersion } = await runtime.integrations.retireWebhookEndpoint(
      tx,
      integration.id,
      integration.version,
      endpointId,
      runtime.clock(),
    );
    await auditChange(runtime, tx, {
      actor,
      action: 'ecosystem.webhook-endpoint.retired',
      resource: { type: 'integration', id: integration.id },
      before: { version: integration.version },
      after: { version: integrationVersion, webhook_endpoint_id: endpointId },
    });
    return 'changed';
  });
}

// RotateIntegrationCredential ---------------------------------------------------------------------

export interface RotateCredentialInput extends IntegrationCommandInput {
  /** A reference to add: its purpose, its endpoint (outbound only) and the variable NAME. */
  readonly add?: unknown;
  /** The id of a reference of this integration to retire. */
  readonly retireReferenceId?: unknown;
}

interface AddReference {
  readonly purpose: CredentialPurpose;
  readonly webhookEndpointId: string | null;
  readonly variableName: string;
}

function readAdd(value: unknown): AddReference | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw requestInvalid(['add']);
  const invalid: string[] = [];
  if (!isCredentialPurpose(value.purpose)) invalid.push('add.purpose');
  const endpoint = value.webhook_endpoint_id ?? null;
  if (value.purpose === 'OUTBOUND_SIGNING' ? !isUuid(endpoint) : endpoint !== null) {
    invalid.push('add.webhook_endpoint_id');
  }
  // the field is named, the value never (plan D-9)
  if (!isVariableName(value.variable_name)) invalid.push('add.variable_name');
  const known = ['purpose', 'webhook_endpoint_id', 'variable_name'];
  if (Object.keys(value).some((k) => !known.includes(k))) invalid.push('add');
  if (invalid.length > 0 || !isCredentialPurpose(value.purpose)) throw requestInvalid(invalid);
  return Object.freeze({
    purpose: value.purpose,
    webhookEndpointId: endpoint as string | null,
    variableName: value.variable_name as string,
  });
}

/**
 * Credential rotation by reference only (FIX-ECO-003 amendment; OD-W10-06 A): add a reference, retire
 * one, or both in one command, each child write under the version the previous one produced. On an
 * operating integration the added name must resolve, and no purpose (for signing, no webhook endpoint)
 * may be left without an unretired reference. The variable name is never returned, audited or logged.
 */
export function rotateIntegrationCredentialCommand(
  runtime: EcosystemRuntime,
  tx: Transaction,
  input: RotateCredentialInput,
): Promise<CommandResult<IntegrationStatusDto>> {
  const name = 'RotateIntegrationCredential';
  let add: AddReference | undefined;
  try {
    add = readAdd(input.add);
    if (input.retireReferenceId !== undefined && !isUuid(input.retireReferenceId)) {
      throw requestInvalid(['retire_reference_id']);
    }
    if (add === undefined && input.retireReferenceId === undefined) {
      throw requestInvalid(['add', 'retire_reference_id']);
    }
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
  const retireId = input.retireReferenceId;
  return integrationCommand(runtime, tx, name, input, async (integration, actor) => {
    const operating = isOperatingIntegration(integration.state);
    const references = await runtime.integrations.listCredentialReferences(tx, integration.id);
    if (add?.webhookEndpointId !== null && add !== undefined) {
      const endpoint = (await runtime.integrations.listWebhookEndpoints(tx, integration.id)).find(
        (e) => e.id === add.webhookEndpointId,
      );
      if (endpoint === undefined) throw new AppError(INTEGRATION_WEBHOOK_ENDPOINT_NOT_FOUND);
      if (endpoint.retiredAt !== null) throw new AppError(INTEGRATION_ENDPOINT_IN_USE);
    }
    const retiring = retireId === undefined ? undefined : references.find((r) => r.id === retireId);
    if (operating) {
      if (add !== undefined) {
        const probe: CredentialReference = Object.freeze({
          id: integration.id,
          integrationId: integration.id,
          purpose: add.purpose,
          webhookEndpointId: add.webhookEndpointId,
          variableName: add.variableName,
          registeredAt: runtime.clock(),
          retiredAt: null,
          createdAt: runtime.clock(),
        });
        if (!isResolvable(runtime, probe)) throw new AppError(INTEGRATION_CREDENTIAL_UNRESOLVABLE);
      }
      if (retiring?.retiredAt === null) {
        // the last reference is counted per purpose and per webhook endpoint: a signing reference of
        // one endpoint never stands in for another's, and neither does a replacement for another
        const sameSlot = (r: { purpose: string; webhookEndpointId: string | null }): boolean =>
          r.purpose === retiring.purpose && r.webhookEndpointId === retiring.webhookEndpointId;
        const left =
          unretired(references).filter((r) => r.id !== retiring.id && sameSlot(r)).length +
          (add !== undefined && sameSlot(add) ? 1 : 0);
        if (left === 0) throw new AppError(INTEGRATION_CREDENTIAL_REQUIRED);
      }
    }
    let version = integration.version;
    let added: string | null = null;
    if (add !== undefined) {
      const write = await runtime.integrations.addCredentialReference(tx, integration.id, version, {
        purpose: add.purpose,
        webhookEndpointId: add.webhookEndpointId,
        variableName: add.variableName,
        registeredAt: runtime.clock(),
      });
      version = write.integrationVersion;
      added = write.value.id;
    }
    if (retireId !== undefined) {
      const write = await runtime.integrations.retireCredentialReference(
        tx,
        integration.id,
        version,
        retireId,
        runtime.clock(),
      );
      version = write.integrationVersion;
    }
    await auditChange(runtime, tx, {
      actor,
      action: 'ecosystem.credential-reference.rotated',
      resource: { type: 'integration', id: integration.id },
      before: { version: integration.version },
      after: {
        version,
        added_reference_id: added,
        added_purpose: add?.purpose ?? null,
        retired_reference_id: retireId ?? null,
      },
    });
    return 'changed';
  });
}

// SyncExternalCatalog -----------------------------------------------------------------------------

export interface SyncCatalogInput {
  readonly actor: unknown;
  readonly operationId: unknown;
  readonly integrationId: unknown;
  /** The catalogue's source label inside the partner's system; also the checkpoint's feed key. */
  readonly externalSource: unknown;
}

/**
 * One page of the partner's catalogue references (OD-W10-05 A: source, id, version and sync time
 * only), from the stored checkpoint, through the port. Only an operating integration accepts partner
 * data (FIX-ECO-003 D-7). The page is fetched before any row is written; an unusable page records
 * nothing (`INTEGRATION_PARTNER_UNAVAILABLE`). A reference whose source version is unchanged is not
 * rewritten; the checkpoint moves to the page's cursor.
 */
export function syncExternalCatalogCommand(
  runtime: EcosystemRuntime,
  tx: Transaction,
  input: SyncCatalogInput,
): Promise<CommandResult<CatalogSyncDto>> {
  const name = 'SyncExternalCatalog';
  const actor = userActor(input.actor, name);
  const id = readId(input.integrationId, 'integration_id');
  return observed(runtime, name, { type: 'Integration', id }, async () => {
    if (!isLabel(input.externalSource)) throw requestInvalid(['external_source']);
    const source = input.externalSource;
    const integration = await loadIntegration(runtime, tx, id);
    assertInboundAccepted(integration);
    const adapter = adapterOf(runtime, integration.adapterKey);
    const checkpoint = await runtime.checkpoints.loadCheckpoint(tx, id, source);
    const page = await fetchCatalogPage(runtime, adapter, checkpoint?.cursorPosition ?? null);
    const aggregate = { type: 'Integration' as const, id };
    if (!(await claimOperation(runtime, tx, aggregate, input.operationId, name))) {
      return frozen('unchanged', id, {
        integration_id: id,
        recorded: 0,
        unchanged: 0,
        more: page.nextCursor !== null,
      });
    }
    const { recorded, unchanged } = await recordCatalogPage(runtime, tx, {
      integration,
      source,
      page,
      actor,
      operation: name,
    });
    return frozen('changed', id, {
      integration_id: id,
      recorded,
      unchanged,
      more: page.nextCursor !== null,
    });
  });
}

/**
 * Writes one fetched catalogue page (FIX-ECO-002 `SyncExternalCatalog`; since FIX-ECO-004 also the
 * `CatalogSync` job): each reference whose source version changed, one hand-over record per
 * reference written (`EXTERNAL_CATALOG_SYNCED`), the checkpoint at the page's cursor and one audit
 * row, in the caller's transaction.
 */
export async function recordCatalogPage(
  runtime: EcosystemRuntime,
  tx: Transaction,
  input: {
    readonly integration: Pick<Integration, 'id' | 'partnerId'>;
    readonly source: string;
    readonly page: CatalogPage;
    readonly actor: CommandActor;
    readonly operation: string;
  },
): Promise<{ readonly recorded: number; readonly unchanged: number }> {
  const { integration, source, page, actor } = input;
  const id = integration.id;
  const syncedAt = runtime.clock();
  let recorded = 0;
  let unchanged = 0;
  // one hand-over record per reference actually written, under that reference's own id
  const written: TransitionRecord[] = [];
  for (const entry of page.entries) {
    assertExternalProvenance({
      externalSource: source,
      externalId: entry.externalId,
      sourceVersion: entry.sourceVersion,
      lastSyncedAt: syncedAt,
    });
    const stored = await runtime.catalog.findCatalogReference(
      tx,
      integration.partnerId,
      source,
      entry.externalId,
    );
    if (stored?.sourceVersion === entry.sourceVersion) {
      unchanged += 1;
      continue;
    }
    const result = await runtime.catalog.recordCatalogReference(tx, {
      partnerId: integration.partnerId,
      externalSource: source,
      externalId: entry.externalId,
      sourceVersion: entry.sourceVersion,
      lastSyncedAt: syncedAt,
    });
    if (result.applied) {
      recorded += 1;
      written.push(
        creationRecord('ExternalCatalogReference', 'syncExternalCatalog', result.value.id),
      );
    } else unchanged += 1;
  }
  await runtime.checkpoints.recordCheckpoint(tx, {
    integrationId: id,
    syncKey: source,
    cursorPosition: page.nextCursor,
    syncedAt,
  });
  await handOver(runtime, tx, input.operation, written, actor);
  await auditChange(runtime, tx, {
    actor,
    action: 'ecosystem.catalog.synced',
    resource: { type: 'integration', id },
    before: null,
    after: { recorded, unchanged, more: page.nextCursor !== null },
  });
  return { recorded, unchanged };
}
