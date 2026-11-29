/**
 * Every table of every domain schema has a retention class (session A's ruling, 2026-11-29,
 * raised by G-FUL-DEL-1: eleven Fulfillment tables had shipped since Wave 4 without one). A table
 * without a class is invisible to the expiry job, to the held reports of the account-deletion run
 * (G-SVC-DEL-1 section 2) and to the coverage check of G-SVC-DEL-2.
 *
 * What it checks: every `CREATE TABLE <schema>.<table>` of the migrations outside the `platform`
 * schema (platform tables are the platform packages' own records, outside this ruling) is either named
 * by a class of the registry or listed below, table by table, under the gap that records it. A new
 * table without a class fails, and so does a listed table that has gained a class (delete it from
 * the list). The list starts with what failed on 2026-11-29 and may only shrink: its counts are a
 * frozen snapshot, and every gap it names must be a registered heading.
 *
 * What it does not prove: that a class's period or reason is right, or that a schema guard matches
 * the class's words (the domains' own retention tests do). Runs under `pnpm test` and
 * `pnpm test:contract`.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { RETENTION_CLASSES } from './registry.js';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const MIGRATIONS = join(repositoryRoot, 'platform', 'database', 'migrations');
const REGISTERS = join(repositoryRoot, 'docs', 'execution');

/**
 * The frozen snapshot of 2026-11-29: how many tables each schema had listed without a class. A list
 * may only shrink below its count (a table that gains a class is deleted from its list); no schema
 * outside the snapshot may be listed. A new table therefore cannot be waved through by adding it to
 * a list: it needs a class. Lowering a count here, never raising it, is the reviewed change that
 * follows a class being registered.
 */
const SNAPSHOT_2026_11_29: Readonly<Record<string, number>> = Object.freeze({
  diagnosis: 19,
  home: 17,
  identity: 21,
  risk: 9,
  supply: 21,
});
const SNAPSHOT_TOTAL = 87;

interface Unclassified {
  readonly gap: string;
  readonly tables: readonly string[];
}

/** The domain tables without a class on 2026-11-29, by schema. Each entry names its gap. */
const UNCLASSIFIED: Readonly<Record<string, Unclassified>> = Object.freeze({
  diagnosis: {
    gap: 'G-DIAG-RET-1',
    tables: [
      'ai_analyses',
      'ai_hypotheses',
      'case_openings',
      'case_operations',
      'deletion_intents',
      'diagnostic_cases',
      'estimate_versions',
      'estimates',
      'human_reviews',
      'intake_answers',
      'media_use_blocks',
      'model_versions',
      'preliminary_scopes',
      'prompt_versions',
      'recommendations',
      'rule_versions',
      'safety_checks',
      'safety_findings',
      'transcripts',
    ],
  },
  home: {
    gap: 'G-HOME-RET-1',
    tables: [
      'communities',
      'equipment',
      'equipment_categories',
      'equipment_identifiers',
      'fact_disputes',
      'fact_provenance',
      'facts',
      'markets',
      'properties',
      'property_addresses',
      'property_systems',
      'service_region_coverage_versions',
      'service_region_postal_codes',
      'service_regions',
      'system_categories',
      'waitlist_deletion_intents',
      'waitlist_entries',
    ],
  },
  identity: {
    gap: 'G-ID-RET-1',
    tables: [
      'auth_identity_references',
      'communication_preferences',
      'consent_types',
      'consents',
      'deletion_intents',
      'deletion_requests',
      'household_invitations',
      'household_members',
      'household_role_permissions',
      'household_roles',
      'households',
      'organization_invitations',
      'organization_memberships',
      'permissions',
      'property_access_grants',
      'role_assignments',
      'role_permissions',
      'roles',
      'terms_acceptances',
      'user_profiles',
      'users',
    ],
  },
  risk: {
    gap: 'G-RISK-RET-1',
    tables: [
      'deletion_decisions',
      'eligibility_blocks',
      'manual_overrides',
      'policy_conditions',
      'policy_decisions',
      'policy_definitions',
      'policy_versions',
      'retention_holds',
      'risk_findings',
    ],
  },
  // BEGIN supply block: delete this whole entry when Marketplace Supply's classes are stacked on
  // this branch (G-FUL-DEL-1 plan section 4); its snapshot count may stay, a list only shrinks
  supply: {
    gap: 'G-SUP-DEL-1',
    tables: [
      'availability',
      'background_checks',
      'contractor_agreement_acceptances',
      'contractors',
      'credentials',
      'eligibility_decisions',
      'eligibility_recalculation_requests',
      'equipment_expertise',
      'evidence_objects',
      'insurance_policies',
      'job_preferences',
      'licenses',
      'manual_confirmations',
      'minimum_tickets',
      'service_profiles',
      'service_zones',
      'skills',
      'technician_skills',
      'technicians',
      'trades',
      'training_records',
    ],
  },
  // END supply block
});

const sql = readdirSync(MIGRATIONS)
  .filter((name) => name.endsWith('.sql'))
  .sort()
  .map((name) => readFileSync(join(MIGRATIONS, name), 'utf8'))
  .join('\n');
/** Every CREATE TABLE form PostgreSQL accepts here (UNLOGGED, IF NOT EXISTS, indentation, digits). */
const CREATE_TABLE =
  /^[ \t]*CREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\s*\(/gim;
/** Any CREATE ... TABLE at all: the parser must account for each one, so a missed form fails loudly. */
const ANY_CREATE_TABLE = /CREATE\s+(?:\w+\s+)*TABLE\b/gi;
const created = [...sql.matchAll(CREATE_TABLE)].map(
  (m) => `${(m[1] ?? '').toLowerCase()}.${(m[2] ?? '').toLowerCase()}`,
);
const domainTables = created.filter((table) => !table.startsWith('platform.'));
const classified = new Set(RETENTION_CLASSES.map((entry) => entry.table));
const listed = Object.entries(UNCLASSIFIED).flatMap(([schema, entry]) =>
  entry.tables.map((table) => `${schema}.${table}`),
);

/** Every gap heading of the execution registers (`### G-XXX-... title`). */
const registeredGaps = new Set(
  readdirSync(REGISTERS, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('founder-decisions-needed.md'))
    .flatMap((name) =>
      [...readFileSync(join(REGISTERS, name), 'utf8').matchAll(/^### (G-[A-Z0-9-]+) /gm)].map(
        (m) => m[1] ?? '',
      ),
    ),
);

describe('every table of every domain schema has a retention class', () => {
  test('the migrations are read: every CREATE TABLE is parsed, the platform schema is left out', () => {
    expect(created).toHaveLength([...sql.matchAll(ANY_CREATE_TABLE)].length);
    expect(domainTables.length).toBeGreaterThan(100);
    expect(domainTables).toContain('fulfillment.service_requests');
    expect(domainTables.some((table) => table.startsWith('platform.'))).toBe(false);
  });

  test('every domain table has a class or is listed under its gap', () => {
    const listedSet = new Set(listed);
    expect(domainTables.filter((table) => !classified.has(table) && !listedSet.has(table))).toEqual(
      [],
    );
  });

  test('a listed table exists, has no class and is listed once', () => {
    const tables = new Set(domainTables);
    expect(listed.filter((table) => !tables.has(table))).toEqual([]);
    expect(listed.filter((table) => classified.has(table))).toEqual([]);
    expect(new Set(listed).size).toBe(listed.length);
  });

  test('each listed schema names a registered gap heading', () => {
    for (const [schema, entry] of Object.entries(UNCLASSIFIED)) {
      expect(registeredGaps.has(entry.gap), `${schema}: ${entry.gap}`).toBe(true);
    }
  });

  test('the lists may only shrink: no schema outside the 2026-11-29 snapshot, no count above it', () => {
    const counts = Object.values(SNAPSHOT_2026_11_29);
    expect(counts.reduce((sum, n) => sum + n, 0)).toBe(SNAPSHOT_TOTAL);
    for (const [schema, entry] of Object.entries(UNCLASSIFIED)) {
      const frozen = SNAPSHOT_2026_11_29[schema];
      expect(frozen, `${schema} is not in the snapshot: give its tables a class`).toBeDefined();
      expect(entry.tables.length, schema).toBeLessThanOrEqual(frozen ?? 0);
    }
    expect(listed.length).toBeLessThanOrEqual(SNAPSHOT_TOTAL);
  });
});
