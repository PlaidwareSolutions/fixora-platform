/**
 * Every table of every domain schema has a retention class (lead ruling with session A, 2026-11-29,
 * raised by G-FUL-DEL-1: eleven Fulfillment tables had shipped since Wave 4 without one). A table
 * without a class is invisible to the expiry job, to the held reports of the account-deletion run
 * (G-SVC-DEL-1 section 2) and to the coverage check of G-SVC-DEL-2.
 *
 * What it checks: every `CREATE TABLE <schema>.<table>` of the migrations outside the `platform`
 * schema (platform tables are the platform packages' own records, outside this ruling) is either named
 * by a class of the registry or listed below, table by table, under the gap that records it. A new
 * table without a class fails, and so does a listed table that has gained a class (delete it from
 * the list). The list starts with what failed on 2026-11-29 and may only shrink.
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
 * The schemas whose uncovered tables no registered gap names yet: reported to the lead on 2026-11-29
 * with this list, to be given a gap id. The set may only shrink.
 */
const PENDING_LEAD_GAP_ID = 'no gap id registered yet (reported to the lead 2026-11-29)';

interface Unclassified {
  readonly gap: string;
  readonly tables: readonly string[];
}

/** The domain tables without a class on 2026-11-29, by schema. Each entry names its gap. */
const UNCLASSIFIED: Readonly<Record<string, Unclassified>> = Object.freeze({
  diagnosis: {
    gap: PENDING_LEAD_GAP_ID,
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
    gap: PENDING_LEAD_GAP_ID,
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
    gap: PENDING_LEAD_GAP_ID,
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
    gap: PENDING_LEAD_GAP_ID,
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
});

const created = readdirSync(MIGRATIONS)
  .filter((name) => name.endsWith('.sql'))
  .flatMap((name) =>
    [
      ...readFileSync(join(MIGRATIONS, name), 'utf8').matchAll(
        /^CREATE TABLE ([a-z_]+)\.([a-z_]+) \(/gm,
      ),
    ].map((m) => `${m[1] ?? ''}.${m[2] ?? ''}`),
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
  test('the migrations are read: domain tables are found, the platform schema is left out', () => {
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

  test('each listed schema names a registered gap, or is one of the schemas reported to the lead', () => {
    for (const [schema, entry] of Object.entries(UNCLASSIFIED)) {
      if (entry.gap === PENDING_LEAD_GAP_ID) continue;
      expect(registeredGaps.has(entry.gap), `${schema}: ${entry.gap}`).toBe(true);
    }
    expect(
      Object.entries(UNCLASSIFIED)
        .filter(([, entry]) => entry.gap === PENDING_LEAD_GAP_ID)
        .map(([schema]) => schema),
    ).toEqual(['diagnosis', 'home', 'identity', 'risk']);
  });
});
