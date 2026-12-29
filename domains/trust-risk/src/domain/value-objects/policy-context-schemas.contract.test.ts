/**
 * The PE-25 policy-context schema contract (ADR-0010 PE-25 and Verification; FIX-RISK-002 decision
 * D14, AC-16): every file under `contracts/schemas/policy-context/` is `<policy-name>.schema.json`
 * for a policy in the committed definition snapshot, and holds only the closed subset of
 * `policy-context-schema.ts` (identifiers, enumerations, numbers, booleans, dates; no free text; no
 * property named for personal data). Each snapshot entry has its file. The architecture rule
 * `ARCH_POLICY_DEFINITION_SNAPSHOT` ties each file to the `contextSchema` its definition module
 * exports.
 *
 * The directory holds its README and each schema committed so far; the test names them. The
 * fixtures below prove the check fails. Runs under `pnpm test` and `pnpm test:contract`.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { MAX_POLICY_NAME_LENGTH } from '@fixora/platform-policy';
import { afterAll, describe, expect, test } from 'vitest';

import { policyContextSchemaFaults } from './policy-context-schema.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
const CONTEXT_DIRECTORY = 'contracts/schemas/policy-context';
const SNAPSHOT = 'contracts/schemas/policy-definitions.json';
const SCHEMA_FILE = /^(.+)\.schema\.json$/;
/** The `definePolicy` name grammar (`@fixora/platform-policy`, lowercase dotted segments). */
const POLICY_NAME = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/;
const isPolicyName = (name: string): boolean =>
  name.length <= MAX_POLICY_NAME_LENGTH && POLICY_NAME.test(name);

/** Every fault of the context-schema directory under `root`, as `<file>: <rule>` lines. */
function policyContextDirectoryFaults(root: string): string[] {
  const faults: string[] = [];
  const snapshot = JSON.parse(readFileSync(join(root, SNAPSHOT), 'utf8')) as {
    entries: { name: string }[];
  };
  const declared = new Set(snapshot.entries.map((entry) => entry.name));
  const found = new Set<string>();
  const files = readdirSync(join(root, CONTEXT_DIRECTORY)).sort();
  for (const file of files) {
    if (file === 'README.md') continue;
    const name = SCHEMA_FILE.exec(file)?.[1];
    if (name === undefined || !isPolicyName(name)) {
      faults.push(`${file}: not <policy-name>.schema.json`);
      continue;
    }
    found.add(name);
    if (!declared.has(name)) faults.push(`${file}: no snapshot entry declares ${name}`);
    let json: unknown;
    try {
      json = JSON.parse(readFileSync(join(root, CONTEXT_DIRECTORY, file), 'utf8'));
    } catch {
      faults.push(`${file}: not JSON`);
      continue;
    }
    for (const fault of policyContextSchemaFaults(json)) faults.push(`${file} ${fault}`);
  }
  for (const name of declared) {
    if (!found.has(name)) faults.push(`${name}.schema.json: missing for the snapshot entry`);
  }
  return faults;
}

const roots: string[] = [];
function fixture(schemas: Record<string, unknown>, names: readonly string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'fixora-policy-context-'));
  roots.push(root);
  mkdirSync(join(root, CONTEXT_DIRECTORY), { recursive: true });
  writeFileSync(join(root, CONTEXT_DIRECTORY, 'README.md'), '# fixture\n');
  writeFileSync(
    join(root, SNAPSHOT),
    JSON.stringify({ version: 1, entries: names.map((name) => ({ name })) }),
  );
  for (const [file, json] of Object.entries(schemas)) {
    writeFileSync(
      join(root, CONTEXT_DIRECTORY, file),
      typeof json === 'string' ? json : JSON.stringify(json),
    );
  }
  return root;
}
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const objectSchema = (properties: Record<string, unknown>): Record<string, unknown> => ({
  type: 'object',
  additionalProperties: false,
  required: [],
  properties,
});

/** Identifiers, enumerations, numbers, booleans and dates: the kinds PE-25 allows. */
const ALLOWED = objectSchema({
  propertyId: { type: 'string', format: 'uuid' },
  tier: { type: 'string', enum: ['standard', 'priority'] },
  jobCount: { type: 'integer', minimum: 0 },
  ratio: { type: 'number' },
  verified: { type: 'boolean' },
  requestedOn: { type: 'string', format: 'date' },
  requestedAt: { type: 'string', format: 'date-time' },
});

const FREE_TEXT =
  'a string must be an identifier (format uuid), a date (format date or date-time) or enumerated (enum or const); free text is refused (ADR-0010 PE-25)';
const PERSONAL = 'a property name may not hold a personal-data token (ADR-0010 PE-25)';

describe('the PE-25 policy-context schema contract', () => {
  test('the repository passes with the schemas committed so far', () => {
    expect(policyContextDirectoryFaults(repoRoot)).toEqual([]);
    expect(readdirSync(join(repoRoot, CONTEXT_DIRECTORY)).sort()).toEqual([
      'README.md',
      // FIX-COM-002 Part 3 (P3-D2): the payout release rule (OD-W6-07)
      'commerce.payout-release.schema.json',
      // FIX-COM-002 D-11, D-12: the fee and refund policies (OD-W6-05, OD-W6-06)
      'commerce.platform-fee.schema.json',
      'commerce.refund.schema.json',
      'diagnosis.safety-check.schema.json',
      // FIX-FUL-006: the homeowner's booking blocks (OD-W4-17)
      'fulfillment.booking-blocks.schema.json',
      'fulfillment.eligibility-freshness.schema.json',
      'fulfillment.matching.schema.json',
      'fulfillment.scheduling.schema.json',
      // G-FUL-002-1 (Q7a): when staff may close a job whose homeowner cannot be reached
      'fulfillment.unreached-homeowner.schema.json',
      // FIX-SVC-002 review M4: the completion evidence conditions (OD-W5-08)
      'service.completion-evidence.schema.json',
      // G-SVC-006-1: the minimum job price (OD-W6-05); no price is in its context
      'service.minimum-job-price.schema.json',
      'supply.onboarding.approval.staff-attestation.schema.json',
      'supply.onboarding.documents.staff-attestation.schema.json',
      'supply.onboarding.identity.staff-attestation.schema.json',
      'supply.onboarding.sandbox.staff-attestation.schema.json',
      'supply.onboarding.training.staff-attestation.schema.json',
      // FIX-RISK-009 D-3: the claim outcome list
      'trust-risk.claim-outcomes.schema.json',
      // FIX-RISK-008 D-3: the complaint category list (OD-W6-15)
      'trust-risk.complaint-categories.schema.json',
      'trust-risk.deletion-veto-window.schema.json',
      'trust-risk.incident-reasons.schema.json',
      'trust-risk.technician-compliance.schema.json',
    ]);
  });

  test('a schema of identifiers, enumerations, numbers, booleans and dates passes', () => {
    expect(
      policyContextDirectoryFaults(
        fixture({ 'fixture.sample-limit.schema.json': ALLOWED }, ['fixture.sample-limit']),
      ),
    ).toEqual([]);
  });

  test('a free-text string fails', () => {
    expect(
      policyContextDirectoryFaults(
        fixture(
          { 'fixture.sample-limit.schema.json': objectSchema({ notes: { type: 'string' } }) },
          ['fixture.sample-limit'],
        ),
      ),
    ).toEqual([`fixture.sample-limit.schema.json /properties/notes: ${FREE_TEXT}`]);
  });

  test('a property on the personal-data list fails: email, firstName, homeAddress, phoneNumber', () => {
    const faults = policyContextDirectoryFaults(
      fixture(
        {
          'fixture.sample-limit.schema.json': objectSchema({
            email: { type: 'boolean' },
            firstName: { type: 'boolean' },
            homeAddress: { type: 'string', format: 'uuid' },
            phoneNumber: { type: 'integer' },
          }),
        },
        ['fixture.sample-limit'],
      ),
    );
    expect(faults).toEqual(
      ['email', 'firstName', 'homeAddress', 'phoneNumber'].map(
        (name) => `fixture.sample-limit.schema.json /properties/${name}: ${PERSONAL}`,
      ),
    );
  });

  test('a stray file, an undeclared schema, a missing schema and invalid JSON fail', () => {
    expect(
      policyContextDirectoryFaults(
        fixture(
          {
            'notes.txt': 'x',
            'fixture.other.schema.json': ALLOWED,
            'fixture.broken.schema.json': '{',
          },
          ['fixture.broken', 'fixture.sample-limit'],
        ),
      ),
    ).toEqual([
      'fixture.broken.schema.json: not JSON',
      'fixture.other.schema.json: no snapshot entry declares fixture.other',
      'notes.txt: not <policy-name>.schema.json',
      'fixture.sample-limit.schema.json: missing for the snapshot entry',
    ]);
  });
});
