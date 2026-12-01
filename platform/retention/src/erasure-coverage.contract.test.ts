/**
 * G-SVC-DEL-2 (the lead's ruling with session A, raised in the G-SVC-DEL-1 review, 2026-11-29;
 * `docs/implementation/G-SVC-DEL-1-plan.md` section 7): nothing in the ADR-0017 account-deletion run
 * knows which domains should answer it, so a domain with no consumer of the account's events stays
 * silent. This interim check makes every domain accounted for.
 *
 * What it checks: every domain directory has exactly one row below; a domain that owns a retention
 * class is a participant, a held reporter, the arbiter or a named exemption, and a domain marked as
 * owning no table owns no class. A participant's manifest consumes `USER_DELETION_DUE` or
 * `ACCOUNT_ERASURE_REQUESTED`; a held reporter's and the arbiter's consume
 * `ACCOUNT_ERASURE_REQUESTED`, and a held reporter also has the registered consumer actor
 * `<domain>.erasure-held-report` (so a manifest line alone does not pass); an exempt domain whose
 * manifest starts consuming either event fails until its row is changed.
 *
 * What it does not prove: that a consumer is composed in `fixora-worker` or behaves correctly (the
 * domains' own suites and the worker suites do), that a participant erases everything it holds, or
 * that an exempt domain's data is handled. The gap stays open. Runs under `pnpm test` and
 * `pnpm test:contract`.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { SYSTEM_ACTORS } from '@fixora/platform-events';

import { RETENTION_CLASSES } from './registry.js';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DOMAINS = join(repositoryRoot, 'domains');

const DELETION_DUE = 'USER_DELETION_DUE';
const ERASURE_REQUESTED = 'ACCOUNT_ERASURE_REQUESTED';

type Coverage =
  /** An ADR-0017 participant: erases or tombstones its own rows on the account's events. */
  | { readonly role: 'participant' }
  /** Reports its tables held in the run (G-SVC-DEL-1 section 2). */
  | { readonly role: 'held-report' }
  /** Trust & Risk: decides the veto or clearance of every intent (ADR-0017 phase 2). */
  | { readonly role: 'arbiter' }
  /** Owns no table in the retention registry. */
  | { readonly role: 'no-tables' }
  /**
   * No participant or held report yet: the reason names the registered gap. No domain was exempt
   * after the second train (2026-12) until FIX-GROW-001 gave Growth its tables (2026-12-01, empty
   * until FIX-GROW-002 writes them); FIX-GROW-004's participant ends that exemption. FIX-INT-001 did
   * the same for Intelligence (2026-12-01); FIX-INT-004's participant ends it.
   */
  | { readonly role: 'exempt'; readonly reason: string };

/** Every domain, by directory. Changing a row is a reviewed change to this gap's record. */
const COVERAGE: Readonly<Record<string, Coverage>> = Object.freeze({
  'customer-identity': { role: 'participant' },
  'diagnosis-ai': { role: 'participant' },
  'home-intelligence': { role: 'participant' },
  engagement: { role: 'participant' },
  'trust-risk': { role: 'arbiter' },
  'service-execution': { role: 'held-report' },
  // G-COM-DEL-1 reporting half (2026-11-29); the erasure half stays open
  commerce: { role: 'held-report' },
  ecosystem: { role: 'held-report' },
  'marketplace-fulfillment': { role: 'held-report' },
  'marketplace-supply': { role: 'held-report' },
  operations: { role: 'held-report' },
  // FIX-GROW-001 (2026-12-01, plan D-17): the growth tables exist and are empty; the ADR-0017
  // participant that erases person-linked rows is FIX-GROW-004's (amendment A-2, OD-W9-21)
  growth: {
    role: 'exempt',
    reason:
      'FIX-GROW-004 builds the Growth erasure participant (USER_DELETION_DUE; ADR-0017); until it is merged the runbook forbids activating erasure for real users',
  },
  // FIX-INT-001 (2026-12-01, plan D-15): the intelligence tables exist and are empty; the ADR-0017
  // participant that erases person-linked rows is FIX-INT-004's (USER_DELETION_DUE, OD-W9-21)
  intelligence: {
    role: 'exempt',
    reason:
      'FIX-INT-004 builds the Intelligence erasure participant (USER_DELETION_DUE; ADR-0017) and the OD-W9-14 withdrawal deletion (CONSENT_WITHDRAWN); until it is merged the runbook forbids activating erasure for real users',
  },
});

/** The `consumes:` list of a domain manifest (a top-level YAML sequence of bare names). */
function consumesOf(manifest: string): string[] {
  const block = /^consumes:\n((?:(?:[ \t]+.*|[ \t]*#.*|)\n)*)/m.exec(manifest)?.[1] ?? '';
  return [...block.matchAll(/^[ \t]+-[ \t]+([A-Z][A-Z0-9_]*)[ \t]*(?:#.*)?$/gm)].map(
    (m) => m[1] ?? '',
  );
}

const manifestOf = (domain: string): string =>
  readFileSync(join(DOMAINS, domain, 'manifest.yaml'), 'utf8');

const ownsClasses = (domain: string): boolean =>
  RETENTION_CLASSES.some((entry) => entry.owner === `@fixora/domain-${domain}`);

describe('G-SVC-DEL-2: every domain is accounted for in the account-deletion run', () => {
  test('the manifest reader finds the consumed names and only them (it can fail)', () => {
    expect(
      consumesOf(
        'publishes:\n  - A_B\nconsumes:\n  - X_Y\n  # a note\n  - Z_1 # why\n\nports:\n  - NOT_ME\n',
      ),
    ).toEqual(['X_Y', 'Z_1']);
    expect(consumesOf('consumes: []\n')).toEqual([]);
  });

  test('every domain directory has exactly one row', () => {
    const directories = readdirSync(DOMAINS, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(Object.keys(COVERAGE).sort()).toEqual(directories);
  });

  test.each(Object.entries(COVERAGE))(
    '%s: its row matches its manifest and the registry',
    (domain, coverage) => {
      const consumes = consumesOf(manifestOf(domain));
      const listens = consumes.includes(DELETION_DUE) || consumes.includes(ERASURE_REQUESTED);
      switch (coverage.role) {
        case 'participant':
          expect(listens, `${domain} consumes neither account event`).toBe(true);
          break;
        case 'held-report':
          expect(consumes, domain).toContain(ERASURE_REQUESTED);
          expect(
            SYSTEM_ACTORS.entries.find((e) => e.key === `${domain}.erasure-held-report`)?.kind,
            `${domain}.erasure-held-report is not a registered consumer actor`,
          ).toBe('consumer');
          break;
        case 'arbiter':
          expect(consumes, domain).toContain(ERASURE_REQUESTED);
          break;
        case 'no-tables':
          expect(ownsClasses(domain), `${domain} owns a retention class`).toBe(false);
          break;
        case 'exempt':
          expect(coverage.reason.trim(), domain).not.toBe('');
          expect(
            listens,
            `${domain} now consumes an account event: move it out of the exemptions`,
          ).toBe(false);
          break;
      }
      if (coverage.role !== 'no-tables') {
        expect(ownsClasses(domain), `${domain} owns no retention class`).toBe(true);
      }
    },
  );
});
