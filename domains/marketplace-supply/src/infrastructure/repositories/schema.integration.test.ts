import * as testing from '@fixora/platform-database/testing';
import type { Database } from '@fixora/platform-database';
import { RETENTION_CLASSES } from '@fixora/platform-retention';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  CREDENTIAL_KINDS,
  CREDENTIAL_STATUSES,
  EVIDENCE_DELETION_STATUSES,
  EVIDENCE_PROCESSING_STATUSES,
  EVIDENCE_RETENTION_POLICIES,
  OPERATION_AGGREGATES,
  TECHNICIAN_STATUSES,
} from '../../domain/value-objects/vocabulary.js';
import { type TestHandle, closeTestDatabase, openTestDatabase } from './supply.test-support.js';

/**
 * AC-1, AC-2, AC-4 and AC-6 of FIX-SUP-001 against a real PostgreSQL: migration `0029` creates all
 * fifteen entities, no foreign key crosses a schema, evidence metadata carries the Data Architecture
 * section 17 columns, no column stores what the open decisions forbid, and every vocabulary of the
 * domain equals its named CHECK.
 */
const ENTITY_TABLES = Object.freeze({
  Contractor: 'contractors',
  Technician: 'technicians',
  Credential: 'credentials',
  License: 'licenses',
  InsurancePolicy: 'insurance_policies',
  BackgroundCheck: 'background_checks',
  TrainingRecord: 'training_records',
  ServiceProfile: 'service_profiles',
  Skill: 'skills',
  Trade: 'trades',
  EquipmentExpertise: 'equipment_expertise',
  ServiceZone: 'service_zones',
  Availability: 'availability',
  MinimumTicket: 'minimum_tickets',
  JobPreference: 'job_preferences',
} as const);

describe('FIX-SUP-001 AC-1, AC-2, AC-4, AC-6: the supply schema', () => {
  let handle: TestHandle | undefined;
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  const rows = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    db().transaction(
      async (tx) =>
        (await tx.query<T & Record<string, never>>(sql, params as never[])).rows as unknown as T[],
    );
  const literalsOf = async (constraint: string): Promise<string[]> => {
    const [row] = await rows<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1 AND connamespace = 'supply'::regnamespace`,
      [constraint],
    );
    expect(row, constraint).toBeDefined();
    return [...(row?.def ?? '').matchAll(/'([^']+)'::text/g)].map((m) => m[1] ?? '').sort();
  };

  beforeAll(async () => {
    handle = await openTestDatabase(testing);
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  test('every entity of specification section 3 has its table, and the four supporting tables exist', async () => {
    const tables = (
      await rows<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'supply'`,
      )
    ).map((r) => r.table_name);
    expect(tables.sort()).toEqual(
      [
        ...Object.values(ENTITY_TABLES),
        'technician_skills',
        'evidence_objects',
        'aggregate_operations',
        // FIX-SUP-002 (0031): the recorded manual confirmation that stands in for Commerce
        'manual_confirmations',
        // FIX-SUP-004 (0033): the consumers' recalculation requests and the decision record
        'eligibility_recalculation_requests',
        'eligibility_decisions',
        // FIX-CON-002 (0038): the labelled agreement acceptance, no wording
        'contractor_agreement_acceptances',
      ].sort(),
    );
  });

  test('G-SUP-DEL-1: every supply table has a registry class, and every Supply class names a supply table', async () => {
    const tables = (
      await rows<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'supply'`,
      )
    ).map((r) => `supply.${r.table_name}`);
    const classes = RETENTION_CLASSES.filter(
      (entry) => entry.owner === '@fixora/domain-marketplace-supply',
    ).map((entry) => entry.table);
    expect(new Set(classes).size).toBe(classes.length);
    expect([...classes].sort()).toEqual(tables.sort());
  });

  test('G-SUP-DEL-1: a trigger refuses DELETE only on the three tables whose retention reason says so', async () => {
    const guarded = (
      await rows<{ table_name: string }>(
        `SELECT DISTINCT c.relname AS table_name FROM pg_trigger t
           JOIN pg_class c ON c.oid = t.tgrelid
         WHERE c.relnamespace = 'supply'::regnamespace AND NOT t.tgisinternal
           AND (t.tgtype & 8) <> 0`,
      )
    ).map((r) => `supply.${r.table_name}`);
    const stated = RETENTION_CLASSES.filter(
      (entry) =>
        entry.owner === '@fixora/domain-marketplace-supply' &&
        entry.status === 'deferred' &&
        /refuses (UPDATE, )?DELETE and TRUNCATE/.test(entry.reason),
    ).map((entry) => entry.table);
    expect(guarded.sort()).toEqual(stated.sort());
    expect(guarded).toHaveLength(3);
  });

  test('no foreign key leaves the supply schema, and no other schema points into it', async () => {
    const crossing = await rows<{ conname: string }>(
      `SELECT conname FROM pg_constraint
       WHERE contype = 'f'
         AND (connamespace = 'supply'::regnamespace OR confrelid IN
              (SELECT oid FROM pg_class WHERE relnamespace = 'supply'::regnamespace))
         AND (SELECT relnamespace FROM pg_class WHERE oid = conrelid) <>
             (SELECT relnamespace FROM pg_class WHERE oid = confrelid)`,
    );
    expect(crossing).toEqual([]);
  });

  test('evidence_objects carries the Data Architecture section 17 columns', async () => {
    const columns = (
      await rows<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'supply' AND table_name = 'evidence_objects'`,
      )
    ).map((r) => r.column_name);
    expect(columns).toEqual(
      expect.arrayContaining([
        'id',
        'owner_domain',
        'owner_entity_type',
        'owner_entity_id',
        'bucket',
        'object_key',
        'content_type',
        'size_bytes',
        'checksum',
        'classification',
        'retention_policy',
        'deletion_status',
        'uploaded_by',
        'uploaded_at',
        'verified_at',
        'processing_status',
      ]),
    );
  });

  test('no column stores a role, an assignment, a price, an insurance minimum or a retention duration', async () => {
    const names = (
      await rows<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = 'supply'`,
      )
    ).map((r) => r.column_name);
    const forbidden =
      /role|permission|membership|assign|price|amount|currency|cents|coverage|additional_insured|retention_(?!policy)|retain_|delete_after|expires_after|ttl/;
    expect(names.filter((name) => forbidden.test(name))).toEqual([]);
  });

  test('no trade, skill or credential list is seeded', async () => {
    const [counts] = await rows<{ trades: string; skills: string; credentials: string }>(
      `SELECT (SELECT count(*) FROM supply.trades) AS trades,
              (SELECT count(*) FROM supply.skills) AS skills,
              (SELECT count(*) FROM supply.credentials) AS credentials`,
    );
    expect(counts).toEqual({ trades: '0', skills: '0', credentials: '0' });
  });

  test('every vocabulary equals its named CHECK', async () => {
    const pairs: readonly (readonly [string, readonly string[]])[] = [
      ['technicians_status_check', TECHNICIAN_STATUSES],
      ['credentials_status_check', CREDENTIAL_STATUSES],
      ['credentials_kind_check', CREDENTIAL_KINDS],
      ['evidence_objects_retention_policy_check', EVIDENCE_RETENTION_POLICIES],
      ['evidence_objects_deletion_status_check', EVIDENCE_DELETION_STATUSES],
      ['evidence_objects_processing_status_check', EVIDENCE_PROCESSING_STATUSES],
      ['aggregate_operations_aggregate_type_check', OPERATION_AGGREGATES],
    ];
    for (const [constraint, values] of pairs) {
      expect(await literalsOf(constraint), constraint).toEqual([...values].sort());
    }
  });

  test('restricted tables and columns carry their classification comment', async () => {
    const comments = await rows<{ name: string; comment: string | null }>(
      `SELECT 'licenses.license_number' AS name,
              col_description('supply.licenses'::regclass, attnum) AS comment
         FROM pg_attribute WHERE attrelid = 'supply.licenses'::regclass AND attname = 'license_number'
       UNION ALL
       SELECT 'insurance_policies.policy_number',
              col_description('supply.insurance_policies'::regclass, attnum)
         FROM pg_attribute WHERE attrelid = 'supply.insurance_policies'::regclass AND attname = 'policy_number'
       UNION ALL
       SELECT 'credentials', obj_description('supply.credentials'::regclass)
       UNION ALL
       SELECT 'background_checks', obj_description('supply.background_checks'::regclass)
       UNION ALL
       SELECT 'training_records', obj_description('supply.training_records'::regclass)
       UNION ALL
       SELECT 'evidence_objects', obj_description('supply.evidence_objects'::regclass)`,
    );
    expect(comments).toHaveLength(6);
    for (const row of comments) expect(row.comment, row.name).toMatch(/^RESTRICTED/);
  });
});
