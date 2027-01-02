import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  APPOINTMENT_STATES,
  ASSIGNMENT_END_REASONS,
  DISPATCH_MODES,
  ELIGIBILITY_RESULTS,
  JOB_OFFER_STATES,
  LOCATION_RETENTION_CLASSES,
  OPERATION_AGGREGATES,
  SERVICE_REQUEST_STATES,
} from '../../domain/value-objects/vocabulary.js';
import { useTestDatabase } from './fulfillment.test-support.js';

/**
 * AC-1, AC-2, AC-4 and AC-6 of FIX-FUL-001 against a real PostgreSQL: migration `0041` creates the
 * nine entities, no foreign key crosses a schema, no column stores what the open decisions forbid,
 * no column can hold a ranking weight, and every vocabulary of the domain equals its named CHECK.
 */
const ENTITY_TABLES = Object.freeze({
  ServiceRequest: 'service_requests',
  MatchCandidate: 'match_candidates',
  JobOffer: 'job_offers',
  Assignment: 'assignments',
  Appointment: 'appointments',
  DispatchAttempt: 'dispatch_attempts',
  TechnicianOperationalLocation: 'technician_operational_locations',
  ETARecord: 'eta_records',
  FulfillmentDecision: 'fulfillment_decisions',
} as const);

describe('FIX-FUL-001 AC-1, AC-2, AC-4, AC-6: the fulfillment schema', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  const rows = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    inTx(
      async (tx) =>
        (await tx.query<T & Record<string, never>>(sql, params as never[])).rows as unknown as T[],
    );
  const literalsOf = async (constraint: string): Promise<string[]> => {
    const [row] = await rows<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conname = $1 AND connamespace = 'fulfillment'::regnamespace`,
      [constraint],
    );
    expect(row, constraint).toBeDefined();
    return [...(row?.def ?? '').matchAll(/'([^']+)'::text/g)].map((m) => m[1] ?? '').sort();
  };
  const columnNames = async (): Promise<string[]> =>
    (
      await rows<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = 'fulfillment'`,
      )
    ).map((r) => r.column_name);

  test('every entity of specification section 3 has its table, and the idempotency table exists', async () => {
    const tables = (
      await rows<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'fulfillment'`,
      )
    ).map((r) => r.table_name);
    expect(tables.sort()).toEqual(
      [
        ...Object.values(ENTITY_TABLES),
        'aggregate_operations',
        // FIX-FUL-002 (0042): the homeowner availability windows of a request
        'request_availability_windows',
        // FIX-FUL-002 Part B (0047): which side retired an appointment for a replacement
        'appointment_reschedules',
      ].sort(),
    );
  });

  test('no foreign key leaves the fulfillment schema, and no other schema points into it', async () => {
    const crossing = await rows<{ conname: string }>(
      `SELECT conname FROM pg_constraint
       WHERE contype = 'f'
         AND (connamespace = 'fulfillment'::regnamespace OR confrelid IN
              (SELECT oid FROM pg_class WHERE relnamespace = 'fulfillment'::regnamespace))
         AND (SELECT relnamespace FROM pg_class WHERE oid = conrelid) <>
             (SELECT relnamespace FROM pg_class WHERE oid = confrelid)`,
    );
    expect(crossing).toEqual([]);
  });

  test('no column stores a fee, a price, a payment, an estimate, an address, a role, a ranking weight or a policy value', async () => {
    const forbidden =
      /(^|_)(price|fee|fees|payment|amount|currency|cents|charge|cost|quote|estimate|score|weight|street|address|role|permission|membership|exclusive|urgency|emergency|ttl|duration|retention_days|retention_period|lead|overlap|reschedule|retries|batch)(_|$)/;
    expect((await columnNames()).filter((name) => forbidden.test(name))).toEqual([]);
  });

  test('a version column exists on the four aggregate roots and nowhere else', async () => {
    const withVersion = (
      await rows<{ table_name: string }>(
        `SELECT table_name FROM information_schema.columns
         WHERE table_schema = 'fulfillment' AND column_name = 'version'`,
      )
    ).map((r) => r.table_name);
    expect(withVersion.sort()).toEqual(
      ['appointments', 'assignments', 'job_offers', 'service_requests'].sort(),
    );
  });

  test('no row is seeded', async () => {
    const [counts] = await rows<{ total: string }>(
      `SELECT (SELECT count(*) FROM fulfillment.service_requests)
            + (SELECT count(*) FROM fulfillment.match_candidates)
            + (SELECT count(*) FROM fulfillment.technician_operational_locations)
            + (SELECT count(*) FROM fulfillment.fulfillment_decisions) AS total`,
    );
    expect(counts?.total).toBe('0');
  });

  test('every vocabulary equals its named CHECK', async () => {
    const pairs: readonly (readonly [string, readonly string[]])[] = [
      ['service_requests_state_check', SERVICE_REQUEST_STATES],
      ['job_offers_state_check', JOB_OFFER_STATES],
      ['appointments_state_check', APPOINTMENT_STATES],
      ['match_candidates_eligibility_result_check', ELIGIBILITY_RESULTS],
      ['dispatch_attempts_mode_check', DISPATCH_MODES],
      ['technician_operational_locations_retention_class_check', LOCATION_RETENTION_CLASSES],
      ['aggregate_operations_aggregate_type_check', OPERATION_AGGREGATES],
      ['assignments_end_reason_check', ASSIGNMENT_END_REASONS],
    ];
    for (const [constraint, values] of pairs) {
      expect(await literalsOf(constraint), constraint).toEqual([...values].sort());
    }
  });

  test('every state column is indexed from its leading column (specification section 12)', async () => {
    const indexes = await rows<{ tablename: string; indexdef: string }>(
      `SELECT tablename, indexdef FROM pg_indexes WHERE schemaname = 'fulfillment'`,
    );
    for (const table of ['service_requests', 'job_offers', 'appointments']) {
      expect(
        indexes.some(
          (i) => i.tablename === table && /\((state|technician_id, state)\b/.test(i.indexdef),
        ),
        table,
      ).toBe(true);
    }
  });

  test('the assignments of one request are indexed, the ended ones too', async () => {
    const indexes = await rows<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes
       WHERE schemaname = 'fulfillment' AND indexname = 'assignments_request_idx'`,
    );
    // to the end of the line: no condition that leaves the ended ones out
    expect(indexes.map((index) => index.indexdef)).toEqual([
      expect.stringMatching(/ON fulfillment\.assignments USING btree \(service_request_id\)$/),
    ]);
  });

  test('every table carries its classification comment, and the location table is RESTRICTED', async () => {
    const comments = await rows<{ name: string; comment: string | null }>(
      `SELECT c.relname AS name, obj_description(c.oid) AS comment
       FROM pg_class c WHERE c.relnamespace = 'fulfillment'::regnamespace AND c.relkind = 'r'`,
    );
    expect(comments).toHaveLength(12);
    for (const row of comments) {
      expect(row.comment, row.name).toMatch(/^(INTERNAL|CONFIDENTIAL|RESTRICTED):/);
    }
    expect(comments.find((r) => r.name === 'technician_operational_locations')?.comment).toMatch(
      /^RESTRICTED/,
    );
  });

  test('every table has EXACTLY the columns the plan names: nothing for a price, a rule or an open decision slips in', async () => {
    const expected: Readonly<Record<string, readonly string[]>> = {
      service_requests: [
        'id',
        'state',
        'state_changed_at',
        'requested_at',
        'requester_user_id',
        'property_id',
        'diagnostic_case_id',
        'trade_code',
        'service_region_id',
        'postal_code',
        'version',
        'created_at',
        'updated_at',
        // FIX-FUL-002 (0042): the policy subject path of the booking, geography ids only
        'geography_scope',
      ],
      match_candidates: [
        'id',
        'service_request_id',
        'technician_id',
        'eligibility_result',
        'eligibility_evaluated_at',
        'override_id',
        'rank',
        'withdrawn_at',
        'created_at',
      ],
      job_offers: [
        'id',
        'match_candidate_id',
        'service_request_id',
        'technician_id',
        'state',
        'state_changed_at',
        'offered_at',
        'expires_at',
        'responded_at',
        'version',
        'created_at',
        'updated_at',
      ],
      assignments: [
        'id',
        'match_candidate_id',
        'service_request_id',
        'technician_id',
        'job_offer_id',
        'assigned_at',
        'ended_at',
        'version',
        'created_at',
        'updated_at',
        // FIX-FUL-008 (the end-reason migration): why an ended assignment ended, a closed code
        'end_reason',
      ],
      appointments: [
        'id',
        'service_request_id',
        'assignment_id',
        'technician_id',
        'state',
        'state_changed_at',
        'window_starts_at',
        'window_ends_at',
        'en_route_at',
        'arrived_at',
        'cancelled_at',
        'version',
        'created_at',
        'updated_at',
      ],
      dispatch_attempts: [
        'id',
        'service_request_id',
        'attempt_number',
        'mode',
        'outcome_code',
        'actor_user_id',
        'attempted_at',
        'created_at',
      ],
      fulfillment_decisions: [
        'id',
        'service_request_id',
        'technician_id',
        'policy_name',
        'policy_version',
        'decision_code',
        'reason_codes',
        'evaluated_at',
        'created_at',
      ],
      technician_operational_locations: [
        'id',
        'technician_id',
        'latitude',
        'longitude',
        'observed_at',
        'expires_at',
        'retention_class',
        'created_at',
        'updated_at',
      ],
      eta_records: [
        'id',
        'service_request_id',
        'appointment_id',
        'expected_arrival_at',
        'source_code',
        'computed_at',
        'created_at',
      ],
      // FIX-FUL-002 (0042): no length, lead time or horizon is a column (the scheduling policy's)
      request_availability_windows: [
        'id',
        'service_request_id',
        'starts_at',
        'ends_at',
        'created_at',
      ],
      // FIX-FUL-002 Part B (0047): a record of who rescheduled; the allowance is the policy's, not a column
      appointment_reschedules: [
        'id',
        'service_request_id',
        'superseded_appointment_id',
        'replacement_appointment_id',
        'side',
        'actor_user_id',
        'requested_at',
        'created_at',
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
       WHERE table_schema = 'fulfillment'`,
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
});
