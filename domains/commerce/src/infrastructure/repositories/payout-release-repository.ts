import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import type {
  IntentResolution,
  NewPayoutReleaseIntent,
  PayeeProviderReference,
  PayeeReferenceRepository,
  PayeeSetupPerson,
  PayoutReleaseIntent,
  PayoutReleaseIntentRepository,
} from '../../domain/aggregates/model.js';
import {
  assertThat,
  isDate,
  isPolicyName,
  isPositiveAmount,
  isProvider,
  isProviderReference,
  isRecord,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import type { PayoutState } from '../../domain/value-objects/vocabulary.js';
import { REQUESTS_NAMED, amountOf, assertTransaction, insertOne, write } from './sql.js';

/**
 * FIX-COM-002 Part 3 (plan P3-D4, P3-D7; migration `0117`): the payee's provider reference and the
 * payout release intent. The reference is append only; the intent's ask is fixed once written and its
 * resolution and reconciliation item are each written once (a guard trigger holds both). Amounts are
 * read as text and built with `@fixora/money` (ADR-0018 M-8). Nothing here is logged.
 */

// the payee's provider reference -----------------------------------------------------------------

const REFERENCE_COLUMNS =
  'id, payee_organization_id, provider, provider_payee_reference, recorded_at, created_at';

interface ReferenceRow extends QueryRow {
  readonly id: string;
  readonly payee_organization_id: string;
  readonly provider: string;
  readonly provider_payee_reference: string;
  readonly recorded_at: Date;
  readonly created_at: Date;
}

const toReference = (row: ReferenceRow): PayeeProviderReference =>
  Object.freeze({
    id: row.id,
    payeeOrganizationId: row.payee_organization_id,
    provider: row.provider,
    providerPayeeReference: row.provider_payee_reference,
    recordedAt: row.recorded_at,
    createdAt: row.created_at,
  });

export function createPayeeReferenceRepository(): PayeeReferenceRepository {
  return Object.freeze<PayeeReferenceRepository>({
    async recordPayeeReference(tx: Transaction, input) {
      const operation = 'recordPayeeReference';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(
        isUuid(input.payeeOrganizationId),
        operation,
        'payeeOrganizationId',
        'a lowercase uuid',
      );
      assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
      assertThat(
        isProviderReference(input.providerPayeeReference),
        operation,
        'providerPayeeReference',
        'a provider reference',
      );
      assertThat(isDate(input.recordedAt), operation, 'recordedAt', 'a valid Date');
      const row = await insertOne<ReferenceRow>(
        tx,
        operation,
        `INSERT INTO commerce.payee_provider_references
           (id, payee_organization_id, provider, provider_payee_reference, recorded_at)
         VALUES ($1, $2, $3, $4, $5) RETURNING ${REFERENCE_COLUMNS}`,
        [
          id,
          input.payeeOrganizationId,
          input.provider,
          input.providerPayeeReference,
          input.recordedAt,
        ],
      );
      return toReference(row);
    },

    async loadPayeeReference(tx: Transaction, payeeOrganizationId, provider) {
      const operation = 'loadPayeeReference';
      assertTransaction(tx, operation);
      assertThat(isUuid(payeeOrganizationId), operation, 'payeeOrganizationId', 'a uuid');
      assertThat(isProvider(provider), operation, 'provider', 'a provider key');
      const row = (
        await tx.query<ReferenceRow>(
          `SELECT ${REFERENCE_COLUMNS} FROM commerce.payee_provider_references
           WHERE payee_organization_id = $1 AND provider = $2`,
          [payeeOrganizationId, provider],
        )
      ).rows[0];
      return row === undefined ? undefined : toReference(row);
    },

    async loadPayeeReferenceById(tx: Transaction, id) {
      const operation = 'loadPayeeReferenceById';
      assertTransaction(tx, operation);
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      const row = (
        await tx.query<ReferenceRow>(
          `SELECT ${REFERENCE_COLUMNS} FROM commerce.payee_provider_references WHERE id = $1`,
          [id],
        )
      ).rows[0];
      return row === undefined ? undefined : toReference(row);
    },

    async lockPayoutReports(tx: Transaction, id) {
      const operation = 'lockPayoutReports';
      assertTransaction(tx, operation);
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      // the row itself is never changed and is read by many; only reports and sends queue here
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `commerce.payout-reports:${id}`,
      ]);
    },

    async loadPayeeByReference(tx: Transaction, provider, providerPayeeReference) {
      const operation = 'loadPayeeByReference';
      assertTransaction(tx, operation);
      assertThat(isProvider(provider), operation, 'provider', 'a provider key');
      assertThat(
        isProviderReference(providerPayeeReference),
        operation,
        'providerPayeeReference',
        'a provider reference',
      );
      const row = (
        await tx.query<ReferenceRow>(
          `SELECT ${REFERENCE_COLUMNS} FROM commerce.payee_provider_references
           WHERE provider = $1 AND provider_payee_reference = $2`,
          [provider, providerPayeeReference],
        )
      ).rows[0];
      return row === undefined ? undefined : toReference(row);
    },

    async recordPayeeSetupPerson(tx: Transaction, input) {
      const operation = 'recordPayeeSetupPerson';
      requireSetupPerson(tx, operation, input);
      assertThat(isDate(input.at), operation, 'at', 'a valid Date');
      await write(
        tx,
        `INSERT INTO commerce.payee_setup_people
           (payee_organization_id, provider, user_id, first_at)
         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
        [input.payeeOrganizationId, input.provider, input.userId, input.at],
      );
    },

    async listPayeeSetupPeople(tx: Transaction, input) {
      const operation = 'listPayeeSetupPeople';
      assertTransaction(tx, operation);
      const { rows } = await tx.query<{ readonly user_id: string } & QueryRow>(
        `SELECT user_id FROM commerce.payee_setup_people
         WHERE payee_organization_id = $1 AND provider = $2 ORDER BY first_at, user_id`,
        [input.payeeOrganizationId, input.provider],
      );
      return Object.freeze(rows.map((row) => row.user_id));
    },

    async isPayeeSetupPerson(tx: Transaction, input) {
      requireSetupPerson(tx, 'isPayeeSetupPerson', input);
      const { rows } = await tx.query(
        `SELECT 1 FROM commerce.payee_setup_people
         WHERE payee_organization_id = $1 AND provider = $2 AND user_id = $3`,
        [input.payeeOrganizationId, input.provider, input.userId],
      );
      return rows.length > 0;
    },

    async hasSentPayoutTo(tx: Transaction, input) {
      requireSetupPerson(tx, 'hasSentPayoutTo', input);
      const { rows } = await tx.query(
        `SELECT 1 FROM commerce.payout_release_intents i
          WHERE i.payee_organization_id = $1 AND i.provider = $2
            AND (i.asked_by_user_id = $3 OR EXISTS (
              SELECT 1 FROM commerce.payout_release_repeats r
               WHERE r.operation_id = i.operation_id AND r.asked_by_user_id = $3)) LIMIT 1`,
        [input.payeeOrganizationId, input.provider, input.userId],
      );
      return rows.length > 0;
    },

    async lockPayeePeople(tx: Transaction, { payeeOrganizationId, provider }) {
      const operation = 'lockPayeePeople';
      assertTransaction(tx, operation);
      assertThat(isUuid(payeeOrganizationId), operation, 'payeeOrganizationId', 'a lowercase uuid');
      assertThat(isProvider(provider), operation, 'provider', 'a provider key');
      await tx.query('SELECT commerce.lock_payee_people($1::uuid, $2)', [
        payeeOrganizationId,
        provider,
      ]);
    },
  });
}

function requireSetupPerson(
  tx: Transaction,
  operation: string,
  input: Omit<PayeeSetupPerson, 'at'>,
): void {
  assertTransaction(tx, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  for (const field of ['payeeOrganizationId', 'userId'] as const) {
    assertThat(isUuid(input[field]), operation, field, 'a lowercase uuid');
  }
  assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
}

// the release intent ------------------------------------------------------------------------------

/**
 * A release request as everything reads it (G-COM-005-9): once a second person asked for it to be sent
 * again, the last repeat's result and item stand for the request's own, which never change.
 */
const RELEASES = `(SELECT i.operation_id, i.payout_id, i.currency, i.amount_minor,
    i.payee_organization_id, i.provider, i.payee_provider_reference_id, i.rule_policy_name,
    i.rule_policy_version, i.asked_by_user_id, i.asked_at, i.created_at,
    CASE WHEN n.id IS NULL THEN i.resolution ELSE n.resolution END AS resolution,
    CASE WHEN n.id IS NULL THEN i.resolved_at ELSE n.resolved_at END AS resolved_at,
    CASE WHEN n.id IS NULL THEN i.reconciliation_item_id ELSE n.reconciliation_item_id END
      AS reconciliation_item_id,
    COALESCE(n.updated_at, i.updated_at) AS updated_at,
    n.id AS repeat_id, n.asked_by_user_id AS repeat_asked_by_user_id, n.asked_at AS repeat_asked_at,
    n.after_attempt AS repeat_after_attempt
  FROM commerce.payout_release_intents i
  LEFT JOIN LATERAL (
    SELECT * FROM commerce.payout_release_repeats r
     WHERE r.operation_id = i.operation_id ORDER BY r.sequence_number DESC LIMIT 1
  ) n ON true)`;

const INTENT_COLUMNS = `r.operation_id, r.payout_id, r.currency, r.amount_minor::text AS amount_minor,
  r.payee_organization_id, r.provider, r.payee_provider_reference_id, r.rule_policy_name,
  r.rule_policy_version, r.asked_by_user_id, r.asked_at, r.resolution, r.resolved_at,
  r.reconciliation_item_id, r.repeat_id, r.repeat_asked_by_user_id, r.repeat_asked_at,
  r.repeat_after_attempt,
  r.created_at, r.updated_at`;

interface IntentRow extends QueryRow {
  readonly operation_id: string;
  readonly payout_id: string;
  readonly currency: string;
  readonly amount_minor: string;
  readonly payee_organization_id: string;
  readonly provider: string;
  readonly payee_provider_reference_id: string;
  readonly rule_policy_name: string;
  readonly rule_policy_version: number;
  readonly asked_by_user_id: string;
  readonly asked_at: Date;
  readonly resolution: IntentResolution | null;
  readonly resolved_at: Date | null;
  readonly reconciliation_item_id: string | null;
  readonly repeat_id: string | null;
  readonly repeat_asked_by_user_id: string | null;
  readonly repeat_asked_at: Date | null;
  readonly repeat_after_attempt: number | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const toIntent = (row: IntentRow): PayoutReleaseIntent =>
  Object.freeze({
    operationId: row.operation_id,
    payoutId: row.payout_id,
    amount: amountOf(row.amount_minor, row.currency),
    payeeOrganizationId: row.payee_organization_id,
    provider: row.provider,
    payeeProviderReferenceId: row.payee_provider_reference_id,
    rule: Object.freeze({
      policyName: row.rule_policy_name,
      policyVersion: row.rule_policy_version,
    }),
    askedByUserId: row.asked_by_user_id,
    askedAt: row.asked_at,
    resolution: row.resolution,
    resolvedAt: row.resolved_at,
    reconciliationItemId: row.reconciliation_item_id,
    repeat:
      row.repeat_id === null ||
      row.repeat_asked_by_user_id === null ||
      row.repeat_asked_at === null ||
      row.repeat_after_attempt === null
        ? null
        : Object.freeze({
            id: row.repeat_id,
            askedByUserId: row.repeat_asked_by_user_id,
            askedAt: row.repeat_asked_at,
            afterAttempt: row.repeat_after_attempt,
          }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const SELECT_SQL = `SELECT ${INTENT_COLUMNS} FROM ${RELEASES} r WHERE r.operation_id = $1`;
const LOCK_SQL =
  'SELECT operation_id FROM commerce.payout_release_intents WHERE operation_id = $1 FOR UPDATE';

function assertNewIntent(input: NewPayoutReleaseIntent, operation: string): void {
  assertThat(isRecord(input), operation, 'input', 'an object');
  assertThat(isUuid(input.operationId), operation, 'operationId', 'a lowercase uuid');
  assertThat(isUuid(input.payoutId), operation, 'payoutId', 'a lowercase uuid');
  assertThat(isPositiveAmount(input.amount), operation, 'amount', 'a positive Money');
  assertThat(isUuid(input.payeeOrganizationId), operation, 'payeeOrganizationId', 'a uuid');
  assertThat(isProvider(input.provider), operation, 'provider', 'a provider key');
  assertThat(
    isUuid(input.payeeProviderReferenceId),
    operation,
    'payeeProviderReferenceId',
    'a uuid',
  );
  assertThat(isRecord(input.rule), operation, 'rule', 'an object');
  assertThat(isPolicyName(input.rule.policyName), operation, 'rule.policyName', 'a policy name');
  assertThat(
    isVersionNumber(input.rule.policyVersion),
    operation,
    'rule.policyVersion',
    'a positive integer',
  );
  assertThat(isUuid(input.askedByUserId), operation, 'askedByUserId', 'a lowercase uuid');
  assertThat(isDate(input.askedAt), operation, 'askedAt', 'a valid Date');
}

const RELEASED: PayoutState = 'RELEASED';
const RELEASE_PENDING: PayoutState = 'RELEASE_PENDING';
const FAILED: PayoutState = 'FAILED';
const PAID: PayoutState = 'PAID';

export function createPayoutReleaseIntentRepository(): PayoutReleaseIntentRepository {
  const load = async (tx: Transaction, id: string): Promise<PayoutReleaseIntent | undefined> => {
    const row = (await tx.query<IntentRow>(SELECT_SQL, [id])).rows[0];
    return row === undefined ? undefined : toIntent(row);
  };
  const reload = async (tx: Transaction, id: string, operation: string) => {
    const found = await load(tx, id);
    if (found === undefined) throw new Error(`${operation}: the release intent cannot be read`);
    return found;
  };
  /** The row an item or a result is written on: the last repeat's when there is one. */
  const rowOf = async (tx: Transaction, id: string, operation: string) => {
    const { repeat } = await reload(tx, id, operation);
    return repeat === null
      ? {
          table: 'commerce.payout_release_intents',
          key: { column: 'operation_id', value: id },
        }
      : { table: 'commerce.payout_release_repeats', key: { column: 'id', value: repeat.id } };
  };

  return Object.freeze<PayoutReleaseIntentRepository>({
    async recordReleaseIntent(tx: Transaction, input) {
      const operation = 'recordReleaseIntent';
      assertTransaction(tx, operation);
      assertNewIntent(input, operation);
      await insertOne(
        tx,
        operation,
        `INSERT INTO commerce.payout_release_intents
           (operation_id, payout_id, currency, amount_minor, payee_organization_id, provider,
            payee_provider_reference_id, rule_policy_name, rule_policy_version, asked_by_user_id,
            asked_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING operation_id`,
        [
          input.operationId,
          input.payoutId,
          input.amount.currency,
          input.amount.amountMinor,
          input.payeeOrganizationId,
          input.provider,
          input.payeeProviderReferenceId,
          input.rule.policyName,
          input.rule.policyVersion,
          input.askedByUserId,
          input.askedAt,
        ],
      );
      return reload(tx, input.operationId, operation);
    },

    async loadReleaseIntent(tx: Transaction, operationId) {
      assertTransaction(tx, 'loadReleaseIntent');
      assertThat(isUuid(operationId), 'loadReleaseIntent', 'operationId', 'a lowercase uuid');
      return load(tx, operationId);
    },

    async lockReleaseIntent(tx: Transaction, operationId) {
      assertTransaction(tx, 'lockReleaseIntent');
      assertThat(isUuid(operationId), 'lockReleaseIntent', 'operationId', 'a lowercase uuid');
      // the request's own row is the lock; read again after it, so a repeat recorded or resolved
      // while this waited is seen
      await tx.query(LOCK_SQL, [operationId]);
      return load(tx, operationId);
    },

    async listReleaseIntents(tx: Transaction, payoutId) {
      const operation = 'listReleaseIntents';
      assertTransaction(tx, operation);
      assertThat(isUuid(payoutId), operation, 'payoutId', 'a lowercase uuid');
      const { rows } = await tx.query<IntentRow>(
        `SELECT ${INTENT_COLUMNS} FROM ${RELEASES} r WHERE r.payout_id = $1
           ORDER BY r.asked_at, r.created_at, r.operation_id`,
        [payoutId],
      );
      return Object.freeze(rows.map(toIntent));
    },

    async recordReleaseRepeat(tx: Transaction, operationId, input) {
      const operation = 'recordReleaseRepeat';
      assertTransaction(tx, operation);
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.askedByUserId), operation, 'askedByUserId', 'a lowercase uuid');
      assertThat(isDate(input.askedAt), operation, 'askedAt', 'a valid Date');
      assertThat(
        Number.isSafeInteger(input.afterAttempt) && input.afterAttempt >= 1,
        operation,
        'afterAttempt',
        'a positive integer',
      );
      // who released is copied from the request, and the foreign key holds it there
      await insertOne(
        tx,
        operation,
        `INSERT INTO commerce.payout_release_repeats
           (operation_id, sequence_number, released_by_user_id, asked_by_user_id, asked_at,
            after_attempt)
         SELECT i.operation_id,
                1 + (SELECT count(*) FROM commerce.payout_release_repeats r
                      WHERE r.operation_id = i.operation_id),
                i.asked_by_user_id, $2, $3, $4
           FROM commerce.payout_release_intents i WHERE i.operation_id = $1
         RETURNING id`,
        [operationId, input.askedByUserId, input.askedAt, input.afterAttempt],
      );
      return reload(tx, operationId, operation);
    },

    async listReleaseSweepCandidates(tx: Transaction, input) {
      const operation = 'listReleaseSweepCandidates';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isDate(input.askedBefore), operation, 'askedBefore', 'a valid Date');
      assertThat(
        Number.isSafeInteger(input.limit) && input.limit >= 1 && input.limit <= 1000,
        operation,
        'limit',
        'an integer from 1 to 1000',
      );
      // unresolved, no item yet, asked before the margin; oldest first (open_idx)
      const { rows } = await tx.query<IntentRow>(
        `SELECT ${INTENT_COLUMNS} FROM ${RELEASES} r
           WHERE r.resolution IS NULL AND r.reconciliation_item_id IS NULL
             AND COALESCE(r.repeat_asked_at, r.asked_at) < $1
           ORDER BY COALESCE(r.repeat_asked_at, r.asked_at), r.operation_id
           LIMIT $2`,
        [input.askedBefore, input.limit],
      );
      return Object.freeze(rows.map(toIntent));
    },

    async listSilentReleases(tx: Transaction, input) {
      const operation = 'listSilentReleases';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isDate(input.releasedBefore), operation, 'releasedBefore', 'a valid Date');
      assertThat(
        Number.isSafeInteger(input.limit) && input.limit >= 1 && input.limit <= 1000,
        operation,
        'limit',
        'an integer from 1 to 1000',
      );
      const { rows } = await tx.query<IntentRow>(
        `SELECT ${INTENT_COLUMNS} FROM ${RELEASES} r
           JOIN commerce.payouts p ON p.id = r.payout_id
          WHERE p.state = $3 AND r.resolution = 'APPLIED' AND r.resolved_at < $1
            AND NOT EXISTS (
              SELECT 1 FROM commerce.payout_release_intents later
               WHERE later.payout_id = r.payout_id
                 AND (later.asked_at, later.created_at, later.operation_id)
                   > (r.asked_at, r.created_at, r.operation_id))
            AND NOT EXISTS (
              SELECT 1 FROM commerce.reconciliation_item_operations o
                JOIN commerce.reconciliation_items i ON i.id = o.reconciliation_item_id
               WHERE o.operation_id = r.operation_id
                 AND (i.status = 'OPEN' OR (i.detected_at >= r.resolved_at
                   AND i.kind IN ('PROVIDER_OUTCOME_UNKNOWN', 'CONFIRMATION_REQUIRED'))))
          ORDER BY r.resolved_at, r.operation_id
          LIMIT $2`,
        [input.releasedBefore, input.limit, RELEASED],
      );
      return Object.freeze(rows.map(toIntent));
    },

    async listUnshownStuckReleases(tx: Transaction, input) {
      const operation = 'listUnshownStuckReleases';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(
        Number.isSafeInteger(input.limit) && input.limit >= 1 && input.limit <= 1000,
        operation,
        'limit',
        'an integer from 1 to 1000',
      );
      const { rows } = await tx.query<IntentRow>(
        `SELECT ${INTENT_COLUMNS} FROM ${RELEASES} r
           JOIN commerce.payouts p ON p.id = r.payout_id
          WHERE p.state = $2 AND r.resolution = 'RECONCILIATION'
            AND NOT EXISTS (
              SELECT 1 FROM commerce.payout_release_intents later
               WHERE later.payout_id = r.payout_id
                 AND (later.asked_at, later.created_at, later.operation_id)
                   > (r.asked_at, r.created_at, r.operation_id))
            AND NOT EXISTS (
              SELECT 1 FROM commerce.reconciliation_item_operations o
                JOIN commerce.reconciliation_items i ON i.id = o.reconciliation_item_id
               WHERE o.operation_id = r.operation_id AND i.status = 'OPEN')
          ORDER BY r.resolved_at, r.operation_id
          LIMIT $1`,
        [input.limit, RELEASE_PENDING],
      );
      return Object.freeze(rows.map(toIntent));
    },

    async listUnshownRepeats(tx: Transaction, input) {
      const operation = 'listUnshownRepeats';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(
        Number.isSafeInteger(input.limit) && input.limit >= 1 && input.limit <= 1000,
        operation,
        'limit',
        'an integer from 1 to 1000',
      );
      const { rows } = await tx.query<IntentRow>(
        `SELECT ${INTENT_COLUMNS} FROM ${RELEASES} r
           JOIN commerce.payouts p ON p.id = r.payout_id
          WHERE p.state = $2 AND r.resolution IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM commerce.payout_release_repeats repeated
               WHERE repeated.operation_id = r.operation_id)
            AND NOT EXISTS (
              SELECT 1 FROM commerce.payout_outcome_reviews review
               WHERE review.operation_id = r.operation_id AND review.confirmed_at IS NOT NULL)
            AND NOT EXISTS (
              SELECT 1 FROM commerce.reconciliation_item_operations o
                JOIN commerce.reconciliation_items i ON i.id = o.reconciliation_item_id
               WHERE o.operation_id = r.operation_id AND i.status = 'OPEN')
          ORDER BY p.state_changed_at DESC, r.operation_id
          LIMIT $1`,
        [input.limit, FAILED],
      );
      return Object.freeze(rows.map(toIntent));
    },

    async listReleasesOfUnappliedReports(tx: Transaction, input) {
      const operation = 'listReleasesOfUnappliedReports';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isDate(input.reportedBefore), operation, 'reportedBefore', 'a valid Date');
      assertThat(input.after === null || isUuid(input.after), operation, 'after', 'a uuid or null');
      assertThat(
        Array.isArray(input.alsoOperationIds) && input.alsoOperationIds.every((id) => isUuid(id)),
        operation,
        'alsoOperationIds',
        'a list of uuids',
      );
      assertThat(
        Number.isSafeInteger(input.limit) && input.limit >= 1 && input.limit <= 1000,
        operation,
        'limit',
        'an integer from 1 to 1000',
      );
      const { rows } = await tx.query<IntentRow>(
        `WITH said AS MATERIALIZED (
             SELECT e.provider, e.provider_object_reference AS reference, n.operation_id,
                    f.recorded_at < $1 AND f.disposition NOT IN ('APPLIED', 'ALREADY_APPLIED')
                      AND (s.outcome IS NULL OR s.outcome NOT IN ('APPLIED', 'ALREADY_APPLIED')) AS waits
               FROM commerce.provider_event_facts f
               JOIN commerce.provider_events e ON e.id = f.provider_event_id
               LEFT JOIN commerce.provider_event_fact_sweeps s ON s.provider_event_id = f.provider_event_id
              CROSS JOIN LATERAL ${REQUESTS_NAMED('f')} AS n (operation_id)
              WHERE f.subject IN ('PAYOUT_RELEASE', 'PAYOUT_PAID')),
           about AS (
             SELECT operation_id FROM said WHERE waits
             UNION
             SELECT known.operation_id FROM said known
               JOIN said late ON late.waits AND late.provider = known.provider
                AND late.reference = known.reference
             UNION
             SELECT o.operation_id FROM commerce.reconciliation_item_operations o
               JOIN commerce.reconciliation_items i ON i.id = o.reconciliation_item_id
              WHERE i.status = 'RESOLVED' AND i.payout_id IS NOT NULL
                AND i.kind IN ('PROVIDER_ANSWER_CONFLICT', 'PROVIDER_OUTCOME_UNKNOWN')
                AND NOT EXISTS (SELECT 1 FROM commerce.item_settlements t
                  WHERE t.reconciliation_item_id = i.id AND t.status = 'CONFIRMED')
             UNION
             SELECT unnest($5::uuid[]))
         SELECT ${INTENT_COLUMNS} FROM ${RELEASES} r
           JOIN commerce.payouts p ON p.id = r.payout_id
          WHERE p.state = ANY ($4::text[]) AND r.resolution IS NOT NULL
            AND ($2::uuid IS NULL OR r.operation_id > $2::uuid)
            AND EXISTS (SELECT 1 FROM about WHERE about.operation_id = r.operation_id)
            AND NOT EXISTS (
              SELECT 1 FROM commerce.reconciliation_item_operations o
                JOIN commerce.reconciliation_items i ON i.id = o.reconciliation_item_id
               WHERE i.status = 'OPEN' AND (o.operation_id = r.operation_id
                  OR (i.kind = 'PROVIDER_ANSWER_CONFLICT' AND i.payout_id = r.payout_id)))
          ORDER BY r.operation_id
          LIMIT $3`,
        [
          input.reportedBefore,
          input.after,
          input.limit,
          [FAILED, RELEASED, PAID],
          input.alsoOperationIds,
        ],
      );
      return Object.freeze(rows.map(toIntent));
    },

    async linkReleaseItem(tx: Transaction, operationId, reconciliationItemId) {
      const operation = 'linkReleaseItem';
      assertTransaction(tx, operation);
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      assertThat(isUuid(reconciliationItemId), operation, 'reconciliationItemId', 'a uuid');
      const { table, key } = await rowOf(tx, operationId, operation);
      const updated = await write(
        tx,
        `UPDATE ${table} SET reconciliation_item_id = $2, updated_at = now()
           WHERE ${key.column} = $1 AND reconciliation_item_id IS NULL AND resolution IS NULL`,
        [key.value, reconciliationItemId],
      );
      return Object.freeze({
        linked: updated.rowCount === 1,
        intent: await reload(tx, operationId, operation),
      });
    },

    async resolveReleaseIntent(tx: Transaction, operationId, input) {
      const operation = 'resolveReleaseIntent';
      assertTransaction(tx, operation);
      assertThat(isUuid(operationId), operation, 'operationId', 'a lowercase uuid');
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(
        (['APPLIED', 'RECONCILIATION'] as readonly unknown[]).includes(input.resolution),
        operation,
        'resolution',
        'APPLIED or RECONCILIATION',
      );
      assertThat(isDate(input.resolvedAt), operation, 'resolvedAt', 'a valid Date');
      const { table, key } = await rowOf(tx, operationId, operation);
      const updated = await write(
        tx,
        `UPDATE ${table} SET resolution = $2, resolved_at = $3, updated_at = now()
           WHERE ${key.column} = $1 AND resolution IS NULL`,
        [key.value, input.resolution, input.resolvedAt],
      );
      return Object.freeze({
        resolved: updated.rowCount === 1,
        intent: await reload(tx, operationId, operation),
      });
    },
  });
}

export const payeeReferenceRepository: PayeeReferenceRepository = createPayeeReferenceRepository();
export const payoutReleaseIntentRepository: PayoutReleaseIntentRepository =
  createPayoutReleaseIntentRepository();
