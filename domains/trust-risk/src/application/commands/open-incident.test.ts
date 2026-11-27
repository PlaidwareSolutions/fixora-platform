import { AppError, isAppError } from '@fixora/platform-errors';
import { POLICY_UNRESOLVED, unresolved } from '@fixora/platform-policy';
import { describe, expect, test } from 'vitest';

import {
  INCIDENT_REASONS_NOT_APPROVED,
  RISK_INPUT_SOURCE_UNAVAILABLE,
} from '../../domain/errors/risk-errors.js';
import { INCIDENT_REASONS_POLICY_NAME } from '../../policies/incident-reasons.js';
import { type ReasonListReads, readReasonList } from './open-incident.js';

/*
 * FIX-RISK-007 decision D-3 (review MINOR-2): every refusing branch of the reason list read, driven
 * over stubbed reads so none depends on what the lifecycle lets a version hold. Each refusal is
 * `INCIDENT_REASONS_NOT_APPROVED`; only a failed read is the retryable `RISK_INPUT_SOURCE_UNAVAILABLE`;
 * the version-row lookup is not reached when the list is already refused.
 */

const AT = new Date('2026-11-27T15:00:00.000Z');
const VERSION_ID = '9b8a7c6d-5e4f-4a3b-8c2d-000000070401';

function version(values: Record<string, unknown>, policy = INCIDENT_REASONS_POLICY_NAME) {
  return { policy, version: 'v3', values };
}

function reads(
  active: () => Promise<unknown>,
  versionIdOf: (label: string) => Promise<string | undefined> = () => Promise.resolve(VERSION_ID),
): ReasonListReads & { readonly lookups: string[] } {
  const lookups: string[] = [];
  return {
    lookups,
    activeVersion: active,
    versionIdOf: (label) => {
      lookups.push(label);
      return versionIdOf(label);
    },
  };
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (isAppError(error)) return error.code;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('FIX-RISK-007 readReasonList: the approved list in force, or a refusal', () => {
  test('an approved list answers its codes, the version row id and its label', async () => {
    const stub = reads(() => Promise.resolve(version({ reasonCodes: ['TEST_REASON_A'] })));
    expect(await readReasonList(stub, AT)).toEqual({
      codes: ['TEST_REASON_A'],
      policyVersionId: VERSION_ID,
      label: 'v3',
    });
    expect(stub.lookups).toEqual(['v3']);
  });

  test.each([
    ['no ACTIVE version', () => Promise.resolve(undefined)],
    [
      'an ambiguity of resolution (POLICY_UNRESOLVED)',
      () => Promise.reject(new AppError(POLICY_UNRESOLVED)),
    ],
    [
      'a governed placeholder',
      () => Promise.resolve(version({ reasonCodes: unresolved('OD-W5-14') })),
    ],
    [
      'a value that is not a list',
      () => Promise.resolve(version({ reasonCodes: 'TEST_REASON_A' })),
    ],
    ['an empty list', () => Promise.resolve(version({ reasonCodes: [] }))],
    ['a malformed entry', () => Promise.resolve(version({ reasonCodes: ['lower_case'] }))],
    [
      'a version of another policy',
      () => Promise.resolve(version({ reasonCodes: ['A'] }, 'trust-risk.deletion-veto-window')),
    ],
    ['a version with an undeclared parameter', () => Promise.resolve(version({ other: ['A'] }))],
  ])('%s is INCIDENT_REASONS_NOT_APPROVED and no row is looked up', async (_label, active) => {
    const stub = reads(active);
    expect(await codeOf(readReasonList(stub, AT))).toBe(INCIDENT_REASONS_NOT_APPROVED.code);
    expect(stub.lookups).toEqual([]);
  });

  test('a version row that cannot be found is INCIDENT_REASONS_NOT_APPROVED', async () => {
    const stub = reads(
      () => Promise.resolve(version({ reasonCodes: ['TEST_REASON_A'] })),
      () => Promise.resolve(undefined),
    );
    expect(await codeOf(readReasonList(stub, AT))).toBe(INCIDENT_REASONS_NOT_APPROVED.code);
  });

  test('any other failed read is the retryable RISK_INPUT_SOURCE_UNAVAILABLE, never a list', async () => {
    const stub = reads(() => Promise.reject(new Error('database down')));
    const error = await readReasonList(stub, AT).catch((caught: unknown) => caught);
    expect(isAppError(error) && error.code).toBe(RISK_INPUT_SOURCE_UNAVAILABLE.code);
    expect(isAppError(error) && error.details).toEqual({ source: 'reason-list' });
  });
});
