/**
 * G-SVC-DEL-2 (registered by `docs/implementation/G-SVC-DEL-1-plan.md` section 7): nothing in the
 * ADR-0017 account-deletion run knows which domains should answer it, so a domain with no consumer
 * of the account's events stays silent. This interim check makes every domain accounted for: each
 * domain directory is named once below, and each that owns a retention class is an erasure
 * participant, a held reporter, the arbiter, or an exemption with its reason. The manifests are the
 * evidence: a participant or reporter must consume the account's event, and an exempt domain that
 * starts consuming one fails until it is moved out of the exemptions. It proves each domain is
 * accounted for, not that an exempt domain's data is handled; the gap stays open. Runs under
 * `pnpm test` and `pnpm test:contract`.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { RETENTION_CLASSES } from './registry.js';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DOMAINS = join(repositoryRoot, 'domains');

const DELETION_DUE = 'USER_DELETION_DUE';
const ERASURE_REQUESTED = 'ACCOUNT_ERASURE_REQUESTED';
const GAP = 'no ADR-0017 participant or held report yet; registered under G-SVC-DEL-2';

type Coverage =
  /** An ADR-0017 participant: erases or tombstones its own rows on the account's events. */
  | { readonly role: 'participant' }
  /** Reports its tables held in the run (G-SVC-DEL-1 section 2). */
  | { readonly role: 'held-report' }
  /** Trust & Risk: decides the veto or clearance of every intent (ADR-0017 phase 2). */
  | { readonly role: 'arbiter' }
  /** Owns no table in the retention registry. */
  | { readonly role: 'no-tables' }
  | { readonly role: 'exempt'; readonly reason: string };

/** Every domain, by directory. Changing a row is a reviewed change to this gap's record. */
const COVERAGE: Readonly<Record<string, Coverage>> = Object.freeze({
  'customer-identity': { role: 'participant' },
  'diagnosis-ai': { role: 'participant' },
  'home-intelligence': { role: 'participant' },
  engagement: { role: 'participant' },
  'trust-risk': { role: 'arbiter' },
  'service-execution': { role: 'held-report' },
  commerce: { role: 'exempt', reason: GAP },
  ecosystem: { role: 'exempt', reason: GAP },
  'marketplace-fulfillment': { role: 'exempt', reason: GAP },
  'marketplace-supply': { role: 'exempt', reason: GAP },
  operations: { role: 'exempt', reason: `${GAP}; G-OPS-001-1 adds its held report` },
  growth: { role: 'no-tables' },
  intelligence: { role: 'no-tables' },
});

/** The `consumes:` list of a domain manifest (a top-level YAML sequence of bare names). */
export function consumesOf(manifest: string): string[] {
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
