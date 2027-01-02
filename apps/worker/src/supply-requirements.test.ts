import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import { createRequirementsPort } from './supply-requirements.js';

/*
 * FIX-RISK-013 D-5, D-6 and D-10: the adapter that feeds Supply's `EligibilityRequirementsPort` from
 * Trust & Risk's requirement-set reader. Only a published `REQUIREMENT_SET` becomes requirements;
 * every other answer, a malformed one included, is `null`, which Supply's pure check turns into
 * `NO_ACTIVE_REQUIREMENTS` (not eligible). `fixora-api` holds the same mapping and tests
 * (`apps/api/src/composition/supply-requirements.test.ts`), except that a set that could not be read
 * rejects here, so that the recalculation writes no decision for it (G-COM-005-62).
 */

const SUBJECT = {
  technicianId: '5e7d1c2b-3a4f-4b6c-9d8e-000000005121',
  contractorId: '5e7d1c2b-3a4f-4b6c-9d8e-000000005111',
};

const SET = {
  kind: 'REQUIREMENT_SET',
  policyName: 'trust-risk.technician-compliance',
  policyVersion: 3,
  policyVersionLabel: 'v3',
  requiredCredentialCodes: ['FIXTURE_CODE_ALPHA'],
  requiredSkillIds: [],
  decisionId: '5e7d1c2b-3a4f-4b6c-9d8e-0000000051d1',
} as const;

describe('FIX-RISK-013 the Supply requirements adapter of fixora-worker', () => {
  test('asks for the technician and maps a published set to the requirements with name and version', async () => {
    const asked: unknown[] = [];
    const port = createRequirementsPort({
      requirementsFor: (request) => {
        asked.push(request);
        return Promise.resolve(SET);
      },
    });
    expect(await port.requirementsFor(SUBJECT)).toEqual({
      policyName: 'trust-risk.technician-compliance',
      policyVersion: 3,
      requiredCredentialCodes: ['FIXTURE_CODE_ALPHA'],
      requiredSkillIds: [],
    });
    expect(asked).toEqual([{ technicianId: SUBJECT.technicianId }]);
  });

  test.each([
    ['no active policy', { kind: 'NO_REQUIREMENT_SET', reason: 'NO_ACTIVE_POLICY' }],
    ['a pending policy', { kind: 'NO_REQUIREMENT_SET', reason: 'POLICY_UNRESOLVED' }],
    ['an empty set', { kind: 'NO_REQUIREMENT_SET', reason: 'EMPTY_REQUIREMENT_SET' }],
    ['an unknown kind', { kind: 'REQUIREMENT_SETS' }],
    ['nothing', undefined],
    ['null', null],
    ['a string', 'REQUIREMENT_SET'],
  ])('%s is null, never a pass', async (_name, answer) => {
    const port = createRequirementsPort({
      requirementsFor: () => Promise.resolve(answer as never),
    });
    expect(await port.requirementsFor(SUBJECT)).toBeNull();
  });

  test('a set that could not be read rejects: no answer and no pass', async () => {
    const port = createRequirementsPort({
      requirementsFor: () =>
        Promise.resolve({ kind: 'NO_REQUIREMENT_SET', reason: 'POLICY_UNAVAILABLE' } as never),
    });
    await expect(port.requirementsFor(SUBJECT)).rejects.toThrow('could not be read');
  });

  test('a rejection and a synchronous throw reject', async () => {
    const rejecting = createRequirementsPort({
      requirementsFor: () => Promise.reject(new Error('trust and risk is down')),
    });
    await expect(rejecting.requirementsFor(SUBJECT)).rejects.toThrow('is down');
    const throwing = createRequirementsPort({
      requirementsFor: () => {
        throw new Error('synchronous failure');
      },
    });
    await expect(throwing.requirementsFor(SUBJECT)).rejects.toThrow('synchronous');
  });

  test('the bootstrap builds the reader on the decision pool and composes no placeholder', () => {
    const source = readFileSync(new URL('./bootstrap.ts', import.meta.url), 'utf8');
    expect(source).toMatch(
      /createComplianceRequirementsReader\(\{\s*database: decisionDatabase,\s*declared: declaredPolicies,/,
    );
    expect(source).not.toContain('NO_REQUIREMENTS');
  });
});
