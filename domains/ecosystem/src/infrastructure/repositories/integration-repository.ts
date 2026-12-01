import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type {
  CredentialReference,
  Integration,
  IntegrationRepository,
  WebhookEndpoint,
} from '../../domain/aggregates/model.js';
import {
  ECOSYSTEM_CREDENTIAL_REFERENCE_NOT_FOUND,
  ECOSYSTEM_INTEGRATION_NOT_FOUND,
} from '../../domain/errors/ecosystem-errors.js';
import { INTEGRATION_WEBHOOK_ENDPOINT_NOT_FOUND } from '../../domain/errors/integration-errors.js';
import {
  assertThat,
  isDate,
  isEndpointUrl,
  isLabel,
  isRecord,
  isUuid,
  isVariableName,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import {
  type CredentialPurpose,
  type IntegrationState,
  type IntegrationTestOutcome,
  isCredentialPurpose,
  isIntegrationState,
  isIntegrationTestOutcome,
} from '../../domain/value-objects/vocabulary.js';
import { isMintedChange } from '../../domain/state-machines/changes.js';
import {
  assertListPage,
  assertTransaction,
  bumpIntegration,
  insertOne,
  keysetAfter,
  saveVersioned,
  write,
} from './sql.js';

/**
 * The Integration repository (FIX-ECO-001 decisions D-1, D-6 to D-8). The integration is saved by
 * compare-and-set, and every child write (registering a webhook endpoint, adding or retiring a
 * credential reference) compares and bumps the integration version in the same transaction, so it
 * is written only under the version the command read. A credential reference holds the NAME of a
 * Railway variable, never a secret (invariant 5; OD-W10-06 A): a name outside the
 * `INTEGRATION_SECRET_` format is refused before any statement and by the schema. A state is saved
 * only from a change a FIX-ECO-003 operation minted (its decision D-2): a hand-built change is a
 * `TypeError` before any statement.
 */

const INTEGRATION_COLUMNS =
  'id, partner_id, adapter_key, state, state_changed_at, version, last_test_outcome, last_tested_at, created_at, updated_at';
const ENDPOINT_COLUMNS = 'id, integration_id, url, retired_at, created_at';
const REFERENCE_COLUMNS =
  'id, integration_id, purpose, webhook_endpoint_id, variable_name, registered_at, retired_at, created_at';

interface IntegrationRow extends QueryRow {
  readonly id: string;
  readonly partner_id: string;
  readonly adapter_key: string;
  readonly state: IntegrationState;
  readonly state_changed_at: Date;
  readonly version: number;
  readonly last_test_outcome: IntegrationTestOutcome | null;
  readonly last_tested_at: Date | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface EndpointRow extends QueryRow {
  readonly id: string;
  readonly integration_id: string;
  readonly url: string;
  readonly retired_at: Date | null;
  readonly created_at: Date;
}

interface ReferenceRow extends QueryRow {
  readonly id: string;
  readonly integration_id: string;
  readonly purpose: CredentialPurpose;
  readonly webhook_endpoint_id: string | null;
  readonly variable_name: string;
  readonly registered_at: Date;
  readonly retired_at: Date | null;
  readonly created_at: Date;
}

const toIntegration = (row: IntegrationRow): Integration =>
  Object.freeze({
    id: row.id,
    partnerId: row.partner_id,
    adapterKey: row.adapter_key,
    state: row.state,
    stateChangedAt: row.state_changed_at,
    version: row.version,
    lastTestOutcome: row.last_test_outcome,
    lastTestedAt: row.last_tested_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const toEndpoint = (row: EndpointRow): WebhookEndpoint =>
  Object.freeze({
    id: row.id,
    integrationId: row.integration_id,
    url: row.url,
    retiredAt: row.retired_at,
    createdAt: row.created_at,
  });

const toReference = (row: ReferenceRow): CredentialReference =>
  Object.freeze({
    id: row.id,
    integrationId: row.integration_id,
    purpose: row.purpose,
    webhookEndpointId: row.webhook_endpoint_id,
    variableName: row.variable_name,
    registeredAt: row.registered_at,
    retiredAt: row.retired_at,
    createdAt: row.created_at,
  });

const SELECT_SQL = `SELECT ${INTEGRATION_COLUMNS} FROM ecosystem.integrations WHERE id = $1`;
const SAVE_SQL = `UPDATE ecosystem.integrations SET
  state_changed_at = CASE WHEN state IS DISTINCT FROM $2 THEN now() ELSE state_changed_at END,
  state = $2, updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $3 RETURNING version`;
const SELECT_VERSION_SQL = 'SELECT version FROM ecosystem.integrations WHERE id = $1';

function assertChildWrite(operation: string, integrationId: unknown, expectedVersion: unknown) {
  assertThat(isUuid(integrationId), operation, 'integrationId', 'a lowercase uuid');
  assertThat(isVersionNumber(expectedVersion), operation, 'expectedVersion', 'a positive integer');
}

export function createIntegrationRepository(): IntegrationRepository {
  return Object.freeze<IntegrationRepository>({
    async createIntegration(tx: Transaction, input) {
      const operation = 'createIntegration';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.partnerId), operation, 'partnerId', 'a lowercase uuid');
      assertThat(isLabel(input.adapterKey), operation, 'adapterKey', 'a provider label');
      const row = await insertOne<IntegrationRow>(
        tx,
        operation,
        `INSERT INTO ecosystem.integrations (id, partner_id, adapter_key) VALUES ($1, $2, $3)
         RETURNING ${INTEGRATION_COLUMNS}`,
        [id, input.partnerId, input.adapterKey],
      );
      return toIntegration(row);
    },

    async loadIntegration(tx: Transaction, id) {
      assertTransaction(tx, 'loadIntegration');
      assertThat(isUuid(id), 'loadIntegration', 'id', 'a lowercase uuid');
      const row = (await tx.query<IntegrationRow>(SELECT_SQL, [id])).rows[0];
      return row === undefined ? undefined : toIntegration(row);
    },

    async saveIntegrationState(tx: Transaction, change) {
      const operation = 'saveIntegrationState';
      assertTransaction(tx, operation);
      assertThat(isRecord(change), operation, 'change', 'an object');
      assertThat(
        isMintedChange(change),
        operation,
        'change',
        'a change a state-machine operation returned',
      );
      assertThat(isUuid(change.id), operation, 'id', 'a lowercase uuid');
      assertThat(isIntegrationState(change.state), operation, 'state', 'an integration state');
      assertThat(isVersionNumber(change.version), operation, 'version', 'a positive integer');
      await saveVersioned(tx, {
        id: change.id,
        updateSql: SAVE_SQL,
        updateParams: [change.id, change.state, change.version],
        currentVersionSql: SELECT_VERSION_SQL,
        notFound: ECOSYSTEM_INTEGRATION_NOT_FOUND,
      });
      const row = (await tx.query<IntegrationRow>(SELECT_SQL, [change.id])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return toIntegration(row);
    },

    async registerWebhookEndpoint(tx: Transaction, integrationId, expectedVersion, input) {
      const operation = 'registerWebhookEndpoint';
      assertTransaction(tx, operation);
      assertChildWrite(operation, integrationId, expectedVersion);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isEndpointUrl(input.url), operation, 'url', 'a storage-valid https address');
      const integrationVersion = await bumpIntegration(tx, integrationId, expectedVersion);
      const row = await insertOne<EndpointRow>(
        tx,
        operation,
        `INSERT INTO ecosystem.webhook_endpoints (id, integration_id, url) VALUES ($1, $2, $3)
         RETURNING ${ENDPOINT_COLUMNS}`,
        [id, integrationId, input.url],
      );
      return Object.freeze({ value: toEndpoint(row), integrationVersion });
    },

    async listWebhookEndpoints(tx: Transaction, integrationId) {
      assertTransaction(tx, 'listWebhookEndpoints');
      assertThat(
        isUuid(integrationId),
        'listWebhookEndpoints',
        'integrationId',
        'a lowercase uuid',
      );
      const { rows } = await tx.query<EndpointRow>(
        `SELECT ${ENDPOINT_COLUMNS} FROM ecosystem.webhook_endpoints
         WHERE integration_id = $1 ORDER BY created_at, id`,
        [integrationId],
      );
      return Object.freeze(rows.map(toEndpoint));
    },

    async addCredentialReference(tx: Transaction, integrationId, expectedVersion, input) {
      const operation = 'addCredentialReference';
      assertTransaction(tx, operation);
      assertChildWrite(operation, integrationId, expectedVersion);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isCredentialPurpose(input.purpose), operation, 'purpose', 'a credential purpose');
      assertThat(
        input.purpose === 'OUTBOUND_SIGNING'
          ? isUuid(input.webhookEndpointId)
          : input.webhookEndpointId === null,
        operation,
        'webhookEndpointId',
        'a lowercase uuid exactly for OUTBOUND_SIGNING',
      );
      assertThat(
        isVariableName(input.variableName),
        operation,
        'variableName',
        'an INTEGRATION_SECRET_ variable name',
      );
      assertThat(isDate(input.registeredAt), operation, 'registeredAt', 'a valid Date');
      const integrationVersion = await bumpIntegration(tx, integrationId, expectedVersion);
      const row = await insertOne<ReferenceRow>(
        tx,
        operation,
        `INSERT INTO ecosystem.integration_credential_refs
           (id, integration_id, purpose, webhook_endpoint_id, variable_name, registered_at)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${REFERENCE_COLUMNS}`,
        [
          id,
          integrationId,
          input.purpose,
          input.webhookEndpointId,
          input.variableName,
          input.registeredAt,
        ],
      );
      return Object.freeze({ value: toReference(row), integrationVersion });
    },

    async retireCredentialReference(
      tx: Transaction,
      integrationId,
      expectedVersion,
      referenceId,
      retiredAt,
    ) {
      const operation = 'retireCredentialReference';
      assertTransaction(tx, operation);
      assertChildWrite(operation, integrationId, expectedVersion);
      assertThat(isUuid(referenceId), operation, 'referenceId', 'a lowercase uuid');
      assertThat(isDate(retiredAt), operation, 'retiredAt', 'a valid Date');
      // ownership first, so a reference of another integration never touches this version
      const owned = await tx.query(
        `SELECT id FROM ecosystem.integration_credential_refs
         WHERE id = $1 AND integration_id = $2`,
        [referenceId, integrationId],
      );
      if (owned.rows.length === 0) throw new AppError(ECOSYSTEM_CREDENTIAL_REFERENCE_NOT_FOUND);
      const integrationVersion = await bumpIntegration(tx, integrationId, expectedVersion);
      const row = (
        await write<ReferenceRow>(
          tx,
          `UPDATE ecosystem.integration_credential_refs SET retired_at = $3
           WHERE id = $1 AND integration_id = $2 RETURNING ${REFERENCE_COLUMNS}`,
          [referenceId, integrationId, retiredAt],
        )
      ).rows[0];
      if (row === undefined) throw new Error(`${operation}: the retired row cannot be read`);
      return Object.freeze({ value: toReference(row), integrationVersion });
    },

    async listIntegrations(tx: Transaction, page) {
      const operation = 'listIntegrations';
      assertTransaction(tx, operation);
      assertListPage(page, operation);
      assertThat(
        page.partnerId === undefined || isUuid(page.partnerId),
        operation,
        'partnerId',
        'a lowercase uuid when present',
      );
      const params: (string | number)[] = [page.limit];
      const where: string[] = [];
      if (page.partnerId !== undefined) {
        params.push(page.partnerId);
        where.push(`partner_id = $${String(params.length)}`);
      }
      if (page.after !== undefined) {
        const clause = await keysetAfter(tx, 'ecosystem.integrations', page.after, params);
        if (clause === undefined) return undefined;
        where.push(clause);
      }
      const { rows } = await tx.query<IntegrationRow>(
        `SELECT ${INTEGRATION_COLUMNS} FROM ecosystem.integrations
         ${where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`}
         ORDER BY created_at, id LIMIT $1`,
        params,
      );
      return Object.freeze(rows.map(toIntegration));
    },

    async listOperatingIntegrations(tx: Transaction, query) {
      const operation = 'listOperatingIntegrations';
      assertTransaction(tx, operation);
      assertThat(isRecord(query), operation, 'query', 'an object');
      assertThat(
        typeof query.limit === 'number' && Number.isSafeInteger(query.limit) && query.limit >= 1,
        operation,
        'limit',
        'a positive integer',
      );
      assertThat(
        query.partnerId === undefined || isUuid(query.partnerId),
        operation,
        'partnerId',
        'a lowercase uuid when present',
      );
      assertThat(
        query.after === undefined || (isRecord(query.after) && isUuid(query.after.id)),
        operation,
        'after',
        'an integration of a previous page when present',
      );
      const { rows } = await tx.query<IntegrationRow>(
        `SELECT ${INTEGRATION_COLUMNS} FROM ecosystem.integrations
         WHERE state IN ('ACTIVE', 'DEGRADED') AND ($2::uuid IS NULL OR partner_id = $2)
           AND ($3::uuid IS NULL OR (created_at, id) > (
             -- the cursor row as stored: created_at keeps microseconds a JS Date would drop
             SELECT cursor.created_at, cursor.id FROM ecosystem.integrations cursor
             WHERE cursor.id = $3))
         ORDER BY created_at, id LIMIT $1`,
        [query.limit, query.partnerId ?? null, query.after?.id ?? null],
      );
      return Object.freeze(rows.map(toIntegration));
    },

    async recordIntegrationTest(tx: Transaction, integrationId, expectedVersion, test) {
      const operation = 'recordIntegrationTest';
      assertTransaction(tx, operation);
      assertChildWrite(operation, integrationId, expectedVersion);
      assertThat(isRecord(test), operation, 'test', 'an object');
      assertThat(isIntegrationTestOutcome(test.outcome), operation, 'outcome', 'a test outcome');
      assertThat(isDate(test.testedAt), operation, 'testedAt', 'a valid Date');
      await saveVersioned(tx, {
        id: integrationId,
        updateSql: `UPDATE ecosystem.integrations SET last_test_outcome = $3, last_tested_at = $4,
          updated_at = now(), version = version + 1
          WHERE id = $1 AND version = $2 RETURNING version`,
        updateParams: [integrationId, expectedVersion, test.outcome, test.testedAt],
        currentVersionSql: SELECT_VERSION_SQL,
        notFound: ECOSYSTEM_INTEGRATION_NOT_FOUND,
      });
      const row = (await tx.query<IntegrationRow>(SELECT_SQL, [integrationId])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return toIntegration(row);
    },

    async retireWebhookEndpoint(tx: Transaction, integrationId, expectedVersion, endpointId, at) {
      const operation = 'retireWebhookEndpoint';
      assertTransaction(tx, operation);
      assertChildWrite(operation, integrationId, expectedVersion);
      assertThat(isUuid(endpointId), operation, 'endpointId', 'a lowercase uuid');
      assertThat(isDate(at), operation, 'retiredAt', 'a valid Date');
      // ownership first, so an endpoint of another integration never touches this version
      const owned = await tx.query(
        'SELECT id FROM ecosystem.webhook_endpoints WHERE id = $1 AND integration_id = $2',
        [endpointId, integrationId],
      );
      if (owned.rows.length === 0) throw new AppError(INTEGRATION_WEBHOOK_ENDPOINT_NOT_FOUND);
      const integrationVersion = await bumpIntegration(tx, integrationId, expectedVersion);
      const row = (
        await write<EndpointRow>(
          tx,
          `UPDATE ecosystem.webhook_endpoints SET retired_at = $3
           WHERE id = $1 AND integration_id = $2 RETURNING ${ENDPOINT_COLUMNS}`,
          [endpointId, integrationId, at],
        )
      ).rows[0];
      if (row === undefined) throw new Error(`${operation}: the retired row cannot be read`);
      return Object.freeze({ value: toEndpoint(row), integrationVersion });
    },

    async listCredentialReferences(tx: Transaction, integrationId) {
      assertTransaction(tx, 'listCredentialReferences');
      assertThat(
        isUuid(integrationId),
        'listCredentialReferences',
        'integrationId',
        'a lowercase uuid',
      );
      const { rows } = await tx.query<ReferenceRow>(
        `SELECT ${REFERENCE_COLUMNS} FROM ecosystem.integration_credential_refs
         WHERE integration_id = $1 ORDER BY registered_at, id`,
        [integrationId],
      );
      return Object.freeze(rows.map(toReference));
    },
  });
}

export const integrationRepository: IntegrationRepository = createIntegrationRepository();
