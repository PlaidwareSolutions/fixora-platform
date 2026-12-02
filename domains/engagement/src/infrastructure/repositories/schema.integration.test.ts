import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  DELIVERY_CHANNELS,
  FEEDBACK_QUESTIONS,
  FEEDBACK_QUESTION_KEYS,
  NOTIFICATION_STATES,
  OPERATION_AGGREGATES,
  REFERRAL_STATES,
  REVIEW_STATES,
} from '../../domain/value-objects/vocabulary.js';
import { refusal, useTestDatabase } from './engagement.test-support.js';

/**
 * AC-1, AC-2 and AC-4 of FIX-ENG-001 against a real PostgreSQL: migration `0059` creates the seven
 * entity tables Wave 7 uses and the idempotency table and nothing else (no conversation, message or
 * referral), no foreign key crosses a schema, no column stores what the founder's decisions and the
 * open decisions forbid, every table has exactly the columns the plan names, every vocabulary equals
 * its named CHECK, and the provider reference is never a key.
 */
const ENTITY_TABLES = Object.freeze({
  MessageTemplate: 'message_templates',
  TemplateVersion: 'template_versions',
  Notification: 'notifications',
  DeliveryAttempt: 'delivery_attempts',
  PreferenceProjection: 'preference_projections',
  Suppression: 'suppressions',
  Review: 'reviews',
  // FIX-ENG-008 D-1: the share link (the engagement-referrals migration)
  Referral: 'referrals',
  // FIX-ENG-004 D-12: the erasure tombstones (the engagement-events-and-erasure migration)
  ErasureIntent: 'erasure_intents',
} as const);

describe('FIX-ENG-001 AC-1, AC-2, AC-4: the engagement schema', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  const rows = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    inTx(
      async (tx) =>
        (await tx.query<T & Record<string, never>>(sql, params as never[])).rows as unknown as T[],
    );
  const literalsOf = async (constraint: string): Promise<string[]> => {
    const [row] = await rows<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conname = $1 AND connamespace = 'engagement'::regnamespace`,
      [constraint],
    );
    expect(row, constraint).toBeDefined();
    return [...(row?.def ?? '').matchAll(/'([^']+)'::text/g)].map((m) => m[1] ?? '').sort();
  };
  const columnNames = async (): Promise<string[]> =>
    (
      await rows<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = 'engagement'`,
      )
    ).map((r) => r.column_name);

  test('the built entities have their tables, the idempotency table exists, and nothing else: no conversation or message (D-2)', async () => {
    const tables = (
      await rows<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'engagement'`,
      )
    ).map((r) => r.table_name);
    // FIX-ENG-006 D-9: the spend guard's claims (no entity of section 3: a ledger, no personal data)
    expect(tables.sort()).toEqual(
      [
        ...Object.values(ENTITY_TABLES),
        'aggregate_operations',
        'email_send_claims',
        // FIX-ENG-007 D-5: a record of the Notification aggregate, not a section 3 entity
        'promotional_sends',
        // FIX-ENG-007 D-11: the unsubscribe link's opt-out request, forwarded to Customer & Identity
        'marketing_opt_out_requests',
        // FIX-ENG-008 D-4: a record of the Referral aggregate, one per attributed sign-up
        'referral_attributions',
      ].sort(),
    );
    expect(tables.some((name) => /conversation|message$|messages/.test(name))).toBe(false);
  });

  test('no foreign key leaves the engagement schema, and no other schema points into it (D-3)', async () => {
    const crossing = await rows<{ conname: string }>(
      `SELECT conname FROM pg_constraint
       WHERE contype = 'f'
         AND (connamespace = 'engagement'::regnamespace OR confrelid IN
              (SELECT oid FROM pg_class WHERE relnamespace = 'engagement'::regnamespace))
         AND (SELECT relnamespace FROM pg_class WHERE oid = conrelid) <>
             (SELECT relnamespace FROM pg_class WHERE oid = confrelid)`,
    );
    expect(crossing).toEqual([]);
  });

  test('no column stores a contact address, another channel, a score, content, a schedule, a period or a price (D-14)', async () => {
    const forbidden =
      /(^|_)(email|phone|sms|push|address|contact|device|token|msisdn|hash|rating|ratings|score|stars?|published|publication|moderat\w*|referral\w*|conversation\w*|answer\w*|variables?|payload|rendered|preview|scheduled|schedule|quiet|frequency|reminder|ttl|duration|window|deadline|expires|retention_days|retention_period|price|amount|payment|fee|cost|role|permission|membership|provider_name|vendor|technician_id|contractor_id)(_|$)/;
    // FIX-HO-014 P4-2 (founder round 34, OD-ENG-001-01): exactly the five fixed-choice answer columns
    // of the decided form are allowed; still no score, rating, free text or anything else
    const FORM = FEEDBACK_QUESTION_KEYS.map((key) => `answer_${key}`);
    // FIX-ENG-008 D-4: the attribution's link to its referral; no reward, amount, expiry or contact
    // column exists (the other words of the pattern still refuse them)
    const REFERRAL = ['referral_id'];
    expect(
      (await columnNames()).filter(
        (name) => forbidden.test(name) && !FORM.includes(name) && !REFERRAL.includes(name),
      ),
    ).toEqual([]);
  });

  test('a version column exists on the roots and nowhere else (D-16)', async () => {
    const withVersion = (
      await rows<{ table_name: string }>(
        `SELECT table_name FROM information_schema.columns
         WHERE table_schema = 'engagement' AND column_name = 'version'`,
      )
    ).map((r) => r.table_name);
    // FIX-ENG-004 D-12: the erasure tombstone is a versioned root too; FIX-ENG-008: the referral
    expect(withVersion.sort()).toEqual([
      'erasure_intents',
      'message_templates',
      'notifications',
      'referrals',
      'reviews',
    ]);
  });

  test('no row is seeded: no template, no catalogue, no preference', async () => {
    const counts = await rows<{ total: string }>(
      `SELECT (SELECT count(*) FROM engagement.message_templates)
            + (SELECT count(*) FROM engagement.template_versions)
            + (SELECT count(*) FROM engagement.notifications)
            + (SELECT count(*) FROM engagement.preference_projections)
            + (SELECT count(*) FROM engagement.suppressions)
            + (SELECT count(*) FROM engagement.reviews)
            + (SELECT count(*) FROM engagement.aggregate_operations) AS total`,
    );
    expect(counts[0]?.total).toBe('0');
  });

  test('every vocabulary equals its named CHECK; every channel column holds IN_APP and EMAIL only (OD-W7-03)', async () => {
    const pairs: readonly (readonly [string, readonly string[]])[] = [
      ['notifications_state_check', NOTIFICATION_STATES],
      ['reviews_state_check', REVIEW_STATES],
      // FIX-ENG-008 D-3: QUALIFIED and EXPIRED are not stored
      ['referrals_state_check', REFERRAL_STATES],
      // FIX-HO-014 P4-2: each answer column holds exactly its question's codes
      ...FEEDBACK_QUESTION_KEYS.map(
        (key) => [`reviews_answer_${key}_check`, FEEDBACK_QUESTIONS[key]] as const,
      ),
      ['message_templates_channel_check', DELIVERY_CHANNELS],
      ['template_versions_channel_check', DELIVERY_CHANNELS],
      ['notifications_channel_check', DELIVERY_CHANNELS],
      ['preference_projections_channel_check', DELIVERY_CHANNELS],
      ['suppressions_channel_check', DELIVERY_CHANNELS],
      ['aggregate_operations_aggregate_type_check', OPERATION_AGGREGATES],
    ];
    for (const [constraint, values] of pairs) {
      expect(await literalsOf(constraint), constraint).toEqual([...values].sort());
    }
    const channelColumns = (
      await rows<{ table_name: string }>(
        `SELECT table_name FROM information_schema.columns
         WHERE table_schema = 'engagement' AND column_name = 'channel'`,
      )
    ).map((r) => r.table_name);
    expect(channelColumns.sort()).toEqual(
      [
        'message_templates',
        'notifications',
        'preference_projections',
        'suppressions',
        'template_versions',
      ].sort(),
    );
  });

  test('the review states exclude MODERATED and PUBLISHED: a PUBLISHED review is refused (OD-W7-06)', async () => {
    const refused = await refusal(
      inTx((tx) =>
        tx.query(
          `INSERT INTO engagement.reviews (work_order_id, requested_of_user_id, requested_at, state)
           VALUES (gen_random_uuid(), gen_random_uuid(), now(), 'PUBLISHED')`,
        ),
      ),
    );
    expect(refused.constraint).toBe('reviews_state_check');
  });

  test('the provider reference is never a key: no primary key, unique constraint, unique index or foreign key holds it (invariant 5)', async () => {
    const keyed = await rows<{ name: string }>(
      `SELECT c.conname AS name FROM pg_constraint c
       JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
       WHERE c.connamespace = 'engagement'::regnamespace AND c.contype IN ('p', 'u', 'f')
         AND a.attname = 'provider_reference'
       UNION
       SELECT i.indexrelid::regclass::text FROM pg_index i
       JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
       WHERE i.indisunique AND a.attname = 'provider_reference'
         AND i.indrelid = 'engagement.delivery_attempts'::regclass`,
    );
    expect(keyed).toEqual([]);
  });

  test('state, recipient, user, time and reference fields used by operational queries are indexed (specification section 12)', async () => {
    const indexes = (
      await rows<{ indexdef: string }>(
        `SELECT indexdef FROM pg_indexes WHERE schemaname = 'engagement'`,
      )
    ).map((r) => r.indexdef);
    for (const leading of [
      'notifications USING btree (recipient_user_id, created_at)',
      'notifications USING btree (state, state_changed_at)',
      'notifications_source_event_key ON engagement.notifications USING btree (source_event_id, recipient_user_id, notification_type, channel) WHERE (source_event_id IS NOT NULL)',
      'delivery_attempts_number_key ON engagement.delivery_attempts USING btree (notification_id, attempt_number)',
      'delivery_attempts USING btree (provider_reference) WHERE (provider_reference IS NOT NULL)',
      'template_versions_number_key ON engagement.template_versions USING btree (message_template_id, version_number)',
      'message_templates_key_channel_key ON engagement.message_templates USING btree (template_key, channel)',
      'suppressions USING btree (user_id, channel, effective_at)',
      'reviews_work_order_key ON engagement.reviews USING btree (work_order_id)',
      'reviews USING btree (requested_of_user_id, state)',
      'reviews USING btree (state, state_changed_at)',
      'aggregate_operations USING btree (recorded_at)',
    ]) {
      expect(
        indexes.some((i) => i.includes(leading)),
        leading,
      ).toBe(true);
    }
  });

  test('every table carries its classification comment; user references, the provider reference and template wording are marked (D-17)', async () => {
    const comments = await rows<{ name: string; comment: string | null }>(
      `SELECT c.relname AS name, obj_description(c.oid) AS comment
       FROM pg_class c WHERE c.relnamespace = 'engagement'::regnamespace AND c.relkind = 'r'`,
    );
    expect(comments).toHaveLength(14);
    const level = (name: string) => comments.find((r) => r.name === name)?.comment?.split(':')[0];
    for (const row of comments) {
      expect(row.comment, row.name).toMatch(/^(INTERNAL|CONFIDENTIAL|RESTRICTED):/);
    }
    for (const name of [
      'message_templates',
      'template_versions',
      'aggregate_operations',
      // FIX-ENG-006 D-9
      'email_send_claims',
    ]) {
      expect(level(name), name).toBe('INTERNAL');
    }
    for (const name of [
      'notifications',
      'delivery_attempts',
      'preference_projections',
      'suppressions',
      'reviews',
      'erasure_intents',
      // FIX-ENG-007 D-5
      'promotional_sends',
      // FIX-ENG-007 D-11
      'marketing_opt_out_requests',
      // FIX-ENG-008 D-1, D-4
      'referrals',
      'referral_attributions',
    ]) {
      expect(level(name), name).toBe('CONFIDENTIAL');
    }
    const columns = await rows<{ name: string; comment: string | null }>(
      `SELECT c.relname || '.' || a.attname AS name, col_description(c.oid, a.attnum) AS comment
       FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
       WHERE c.relnamespace = 'engagement'::regnamespace AND c.relkind = 'r' AND a.attnum > 0
         AND col_description(c.oid, a.attnum) IS NOT NULL`,
    );
    expect(columns.map((r) => r.name).sort()).toEqual(
      [
        'template_versions.subject_text',
        'template_versions.body_text',
        'notifications.recipient_user_id',
        // FIX-ENG-002 D-9 (the engagement-notification-read migration)
        'notifications.read_at',
        // FIX-ENG-004 D-8, D-12 (the engagement-events-and-erasure migration)
        'notifications.withheld_at',
        'notifications.withheld_reason',
        'notifications.stale_flagged_at',
        'erasure_intents.user_id',
        'erasure_intents.account_intent_id',
        'delivery_attempts.provider_reference',
        'preference_projections.user_id',
        'suppressions.user_id',
        'reviews.requested_of_user_id',
        // FIX-ENG-007 D-5 (the engagement-promotional-delivery migration)
        'promotional_sends.recipient_user_id',
        // FIX-ENG-007 D-11 (the engagement-marketing-opt-out migration)
        'marketing_opt_out_requests.user_id',
        // FIX-ENG-008 (the engagement-referrals migration): both people and the share reference
        'referrals.referrer_user_id',
        'referrals.reference',
        'referral_attributions.referred_user_id',
        // FIX-HO-014 P4-2 (the engagement-review-answers migration)
        ...FEEDBACK_QUESTION_KEYS.map((key) => `reviews.answer_${key}`),
      ].sort(),
    );
    for (const row of columns) {
      expect(row.comment, row.name).toMatch(/^(INTERNAL|CONFIDENTIAL|RESTRICTED): .*never logged/);
      if (row.name.includes('_user_id') || row.name.endsWith('.user_id')) {
        expect(row.comment, row.name).toMatch(/^CONFIDENTIAL:/);
      }
    }
  });

  test('every table has EXACTLY the columns the plan names: nothing for an address, a score or an open decision slips in', async () => {
    const expected: Readonly<Record<string, readonly string[]>> = {
      message_templates: [
        'id',
        'template_key',
        'channel',
        // FIX-ENG-007 D-2
        'message_class',
        'version',
        'created_at',
        'updated_at',
      ],
      template_versions: [
        'id',
        'message_template_id',
        'channel',
        'version_number',
        'subject_text',
        'body_text',
        'created_at',
      ],
      notifications: [
        'id',
        'recipient_user_id',
        'notification_type',
        'channel',
        'template_version_id',
        'related_record_type',
        'related_record_id',
        'source_event_id',
        'state',
        'state_changed_at',
        // FIX-ENG-002 D-9: the inbox read mark (the engagement-notification-read migration)
        'read_at',
        // FIX-ENG-004 D-8: the withheld mark
        'withheld_at',
        'withheld_reason',
        // FIX-ENG-004 review m-1: the stale mark
        'stale_flagged_at',
        // FIX-ENG-007 D-2, D-6: the class and the reason a notice ended
        'message_class',
        'final_reason',
        'version',
        'created_at',
        'updated_at',
      ],
      // FIX-ENG-004 D-12: the erasure tombstone
      // FIX-ENG-006 D-9: the key and the claim instant, nothing personal
      email_send_claims: ['idempotency_key', 'claimed_at'],
      erasure_intents: [
        'id',
        'user_id',
        'account_intent_id',
        'generation',
        'phase',
        'requested_at',
        'erasable_from',
        'decided_at',
        'deleted_at',
        'version',
        'created_at',
        'updated_at',
      ],
      delivery_attempts: [
        'id',
        'notification_id',
        'attempt_number',
        'attempted_at',
        'provider_reference',
        'outcome_code',
        'outcome_recorded_at',
        'created_at',
      ],
      preference_projections: [
        'user_id',
        'channel',
        'topic',
        'enabled',
        'source_occurred_at',
        'created_at',
        'updated_at',
      ],
      // FIX-ENG-007 D-9: the scope (ALL or MARKETING)
      suppressions: [
        'id',
        'user_id',
        'channel',
        'reason_code',
        'scope',
        'effective_at',
        'created_at',
      ],
      // FIX-ENG-007 D-5: bare Growth ids, the person, the campaign type and the settlement
      promotional_sends: [
        'id',
        'campaign_recipient_id',
        'source_event_id',
        'campaign_id',
        'campaign_run_id',
        'recipient_user_id',
        'campaign_type',
        'created_at',
        'settled_at',
        'settled_outcome',
      ],
      // FIX-ENG-007 D-11: the person and three instants; no token, notice or address
      marketing_opt_out_requests: [
        'id',
        'user_id',
        'requested_at',
        'forwarded_at',
        'stale_flagged_at',
        'created_at',
      ],
      // FIX-ENG-008 D-1, D-2: the referrer, the reference, the state and its instants; no referred
      // person, reward, amount, expiry, name or address
      referrals: [
        'id',
        'referrer_user_id',
        'reference',
        'state',
        'shared_at',
        'attributed_at',
        'version',
        'created_at',
        'updated_at',
      ],
      // FIX-ENG-008 D-4: the referral, the referred person, the registration event and the instant
      referral_attributions: [
        'id',
        'referral_id',
        'referred_user_id',
        'source_event_id',
        'attributed_at',
        'created_at',
      ],
      reviews: [
        'id',
        'work_order_id',
        'requested_of_user_id',
        'requested_at',
        'state',
        'state_changed_at',
        'submitted_at',
        // FIX-HO-014 P4-2: the five fixed-choice answers of founder round 34
        ...FEEDBACK_QUESTION_KEYS.map((key) => `answer_${key}`),
        'version',
        'created_at',
        'updated_at',
      ],
      aggregate_operations: [
        'aggregate_type',
        'aggregate_id',
        'operation_id',
        'command',
        'recorded_at',
      ],
    };
    const actual = await rows<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE table_schema = 'engagement'`,
    );
    const byTable = new Map<string, string[]>();
    for (const { table_name, column_name } of actual) {
      byTable.set(table_name, [...(byTable.get(table_name) ?? []), column_name]);
    }
    expect([...byTable.keys()].sort()).toEqual(Object.keys(expected).sort());
    for (const [table, columns] of Object.entries(expected)) {
      expect((byTable.get(table) ?? []).sort(), table).toEqual([...columns].sort());
    }
  });

  test('every entity table refuses DELETE and TRUNCATE by a trigger; only the idempotency keys are deletable (D-12)', async () => {
    const triggers = await rows<{ table_name: string; events: string }>(
      `SELECT c.relname AS table_name,
              coalesce(string_agg(CASE WHEN t.tgtype & 8 <> 0 THEN 'DELETE' END, ','), '') ||
              ',' || coalesce(string_agg(CASE WHEN t.tgtype & 32 <> 0 THEN 'TRUNCATE' END, ','), '')
                AS events
       FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
       WHERE c.relnamespace = 'engagement'::regnamespace AND NOT t.tgisinternal
       GROUP BY c.relname`,
    );
    const guarded = new Set(
      triggers
        .filter((t) => t.events.includes('DELETE') && t.events.includes('TRUNCATE'))
        .map((t) => t.table_name),
    );
    for (const table of Object.values(ENTITY_TABLES)) expect(guarded.has(table), table).toBe(true);
    // FIX-ENG-007 D-5, D-14: deleted only by the erasure pass
    expect(guarded.has('promotional_sends')).toBe(true);
    expect(guarded.has('marketing_opt_out_requests')).toBe(true);
    // FIX-ENG-008 D-10
    expect(guarded.has('referral_attributions')).toBe(true);
    expect(guarded.has('aggregate_operations')).toBe(false);
  });

  test('each entity table refuses TRUNCATE with its own named guard (DELETE: each repository suite)', async () => {
    const guards: Readonly<Record<string, string>> = {
      message_templates: 'message_templates_no_delete',
      template_versions: 'template_versions_append_only',
      notifications: 'notifications_no_delete',
      delivery_attempts: 'delivery_attempts_no_delete',
      preference_projections: 'preference_projections_no_delete',
      suppressions: 'suppressions_append_only',
      reviews: 'reviews_no_delete',
      referrals: 'referrals_no_delete',
      erasure_intents: 'erasure_intents_no_delete',
    };
    for (const [table, guard] of Object.entries(guards)) {
      // CASCADE reaches the referencing tables, but the named table's trigger fires first
      const truncated = await refusal(
        inTx((tx) => tx.query(`TRUNCATE engagement.${table} CASCADE`)),
      );
      expect(truncated.constraint, table).toBe(guard);
    }
  });
});
