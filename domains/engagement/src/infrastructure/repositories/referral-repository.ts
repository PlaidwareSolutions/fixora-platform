import { randomUUID } from 'node:crypto';

import type { QueryRow, Transaction } from '@fixora/platform-database';

import type { Referral, ReferralRepository } from '../../domain/aggregates/model.js';
import { ENGAGEMENT_REFERRAL_NOT_FOUND } from '../../domain/errors/engagement-application-errors.js';
import { isMintedChange } from '../../domain/state-machines/changes.js';
import {
  assertThat,
  isDate,
  isRecord,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import { isReferralReference } from '../../domain/value-objects/referral-reference.js';
import { type ReferralState, isReferralState } from '../../domain/value-objects/vocabulary.js';
import { assertTransaction, saveVersioned, write } from './sql.js';

/**
 * The Referral repository (FIX-ENG-008 plan D-1, D-2, D-4, section 5; OD-W9-09 option B). One
 * referral per referrer: a second creation, and the loser of two concurrent ones, reads the row that
 * exists. The referral is saved by compare-and-set and only from a change one of the FIX-ENG-008
 * operations returned; the database guard accepts only the machine's moves and never changes the
 * referrer or the reference. Attributions are append-only, one per referred person and one per
 * source event; nothing here reads them back (D-4: `GetReferral` never counts them). The
 * repository names only `engagement.*` tables, binds every value and logs nothing.
 */

const COLUMNS = `id, referrer_user_id, reference, state, shared_at, attributed_at, version,
  created_at, updated_at`;

interface ReferralRow extends QueryRow {
  readonly id: string;
  readonly referrer_user_id: string;
  readonly reference: string;
  readonly state: ReferralState;
  readonly shared_at: Date | null;
  readonly attributed_at: Date | null;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const toReferral = (row: ReferralRow): Referral =>
  Object.freeze({
    id: row.id,
    referrerUserId: row.referrer_user_id,
    reference: row.reference,
    state: row.state,
    sharedAt: row.shared_at,
    attributedAt: row.attributed_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const SELECT_SQL = `SELECT ${COLUMNS} FROM engagement.referrals WHERE id = $1`;
const SELECT_BY_REFERRER_SQL = `SELECT ${COLUMNS} FROM engagement.referrals
  WHERE referrer_user_id = $1`;
const LOCK_BY_REFERENCE_SQL = `SELECT ${COLUMNS} FROM engagement.referrals
  WHERE reference = $1 FOR UPDATE`;
const INSERT_SQL = `INSERT INTO engagement.referrals (id, referrer_user_id, reference, created_at)
  VALUES ($1, $2, $3, $4) ON CONFLICT (referrer_user_id) DO NOTHING RETURNING ${COLUMNS}`;
const SAVE_SQL = `UPDATE engagement.referrals SET state = $2, shared_at = $3, attributed_at = $4,
  updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $5 RETURNING version`;
const SELECT_VERSION_SQL = 'SELECT version FROM engagement.referrals WHERE id = $1';
const INSERT_ATTRIBUTION_SQL = `INSERT INTO engagement.referral_attributions
  (id, referral_id, referred_user_id, source_event_id, attributed_at)
  VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`;

export function createReferralRepository(): ReferralRepository {
  return Object.freeze<ReferralRepository>({
    async createReferral(tx: Transaction, input) {
      const operation = 'createReferral';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.referrerUserId), operation, 'referrerUserId', 'a lowercase uuid');
      assertThat(
        isReferralReference(input.reference),
        operation,
        'reference',
        'a 27 character base64url reference',
      );
      assertThat(isDate(input.createdAt), operation, 'createdAt', 'a valid Date');
      const inserted = (
        await write<ReferralRow>(tx, INSERT_SQL, [
          id,
          input.referrerUserId,
          input.reference,
          input.createdAt,
        ])
      ).rows[0];
      if (inserted !== undefined) {
        return Object.freeze({ created: true, referral: toReferral(inserted) });
      }
      const existing = (await tx.query<ReferralRow>(SELECT_BY_REFERRER_SQL, [input.referrerUserId]))
        .rows[0];
      if (existing === undefined) throw new Error(`${operation}: the referral cannot be read`);
      return Object.freeze({ created: false, referral: toReferral(existing) });
    },

    async loadReferral(tx: Transaction, id) {
      assertTransaction(tx, 'loadReferral');
      assertThat(isUuid(id), 'loadReferral', 'id', 'a lowercase uuid');
      const row = (await tx.query<ReferralRow>(SELECT_SQL, [id])).rows[0];
      return row === undefined ? undefined : toReferral(row);
    },

    async findReferralByReferrer(tx: Transaction, referrerUserId) {
      const operation = 'findReferralByReferrer';
      assertTransaction(tx, operation);
      assertThat(isUuid(referrerUserId), operation, 'referrerUserId', 'a lowercase uuid');
      const row = (await tx.query<ReferralRow>(SELECT_BY_REFERRER_SQL, [referrerUserId])).rows[0];
      return row === undefined ? undefined : toReferral(row);
    },

    async lockReferralByReference(tx: Transaction, reference) {
      const operation = 'lockReferralByReference';
      assertTransaction(tx, operation);
      assertThat(
        isReferralReference(reference),
        operation,
        'reference',
        'a 27 character base64url reference',
      );
      const row = (await tx.query<ReferralRow>(LOCK_BY_REFERENCE_SQL, [reference])).rows[0];
      return row === undefined ? undefined : toReferral(row);
    },

    async saveReferral(tx: Transaction, change) {
      const operation = 'saveReferral';
      assertTransaction(tx, operation);
      assertThat(isRecord(change), operation, 'change', 'an object');
      // FIX-ENG-003 D-2 (AC-3): only a change a state-machine operation returned is saved
      assertThat(
        isMintedChange(change),
        operation,
        'change',
        'a change a state-machine operation returned',
      );
      assertThat(isUuid(change.id), operation, 'id', 'a lowercase uuid');
      assertThat(isReferralState(change.state), operation, 'state', 'a referral state');
      assertThat(
        change.sharedAt === null || isDate(change.sharedAt),
        operation,
        'sharedAt',
        'a valid Date or null',
      );
      assertThat(
        change.attributedAt === null || isDate(change.attributedAt),
        operation,
        'attributedAt',
        'a valid Date or null',
      );
      assertThat(isVersionNumber(change.version), operation, 'version', 'a positive integer');
      await saveVersioned(tx, {
        id: change.id,
        updateSql: SAVE_SQL,
        updateParams: [
          change.id,
          change.state,
          change.sharedAt,
          change.attributedAt,
          change.version,
        ],
        currentVersionSql: SELECT_VERSION_SQL,
        notFound: ENGAGEMENT_REFERRAL_NOT_FOUND,
      });
      const row = (await tx.query<ReferralRow>(SELECT_SQL, [change.id])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return toReferral(row);
    },

    async recordAttribution(tx: Transaction, input) {
      const operation = 'recordAttribution';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.referralId), operation, 'referralId', 'a lowercase uuid');
      assertThat(isUuid(input.referredUserId), operation, 'referredUserId', 'a lowercase uuid');
      assertThat(isUuid(input.sourceEventId), operation, 'sourceEventId', 'a lowercase uuid');
      assertThat(isDate(input.attributedAt), operation, 'attributedAt', 'a valid Date');
      const result = await write(tx, INSERT_ATTRIBUTION_SQL, [
        randomUUID(),
        input.referralId,
        input.referredUserId,
        input.sourceEventId,
        input.attributedAt,
      ]);
      return Object.freeze({ recorded: result.rowCount === 1 });
    },
  });
}

export const referralRepository: ReferralRepository = createReferralRepository();
