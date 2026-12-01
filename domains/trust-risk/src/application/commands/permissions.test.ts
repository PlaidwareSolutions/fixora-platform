import { isPermissionDefinition } from '@fixora/platform-auth';
import { describe, expect, test } from 'vitest';

import { createDeclaredPolicies } from '../../domain/value-objects/declared-policies.js';
import { VERSION_ID } from '../../domain/value-objects/fixtures.test-support.js';
import { observed, operations } from './operations.test-support.js';
import {
  INTENDED_HOLDER,
  PERMISSION_TABLE,
  TRUST_RISK_PERMISSIONS,
  TRUST_RISK_PERMISSION_OWNER,
  TRUST_RISK_RESOURCE_TYPES,
} from './permissions.js';

/*
 * FIX-RISK-002 D3 (ADR-0010 PE-18; ADR-0012 R11, R12, R16, R17): the declared permissions, their
 * table, and every command and query descriptor held equal to it (the permission it names and the
 * resource type its `resource(input)` returns).
 */

const ALL = operations(observed(), { declared: createDeclaredPolicies([]) });
const ID = VERSION_ID;

/** A request naming `ID` in every id field a descriptor reads. */
const REQUEST = {
  versionId: ID,
  decisionId: ID,
  holdId: ID,
  blockId: ID,
  policyName: 'fixture.policy',
  expectedVersion: 1,
} as never;

describe('the Trust & Risk permissions (D3)', () => {
  test('are twenty-eight declared keys owned by trust-risk, in the <resource>.<action> grammar', () => {
    expect(PERMISSION_TABLE.map((row) => row.key)).toEqual([
      'policy-version.create',
      'policy-version.validate',
      'policy-version.approve',
      'policy-version.activate',
      'policy-version.retire',
      'policy-version.read',
      'policy-decision.read',
      'policy.preview',
      'retention-hold.place',
      'retention-hold.release',
      'retention-hold.read',
      'risk.finding.read',
      'risk.finding.record',
      'risk.eligibility-block.create',
      'risk.eligibility-block.clear',
      'risk.eligibility-block.read',
      'risk.manual-override.create',
      'risk.manual-override.read',
      'risk.incident.open',
      'risk.incident.read',
      'risk.complaint.open',
      'risk.complaint.advance',
      'risk.complaint.read',
      'risk.claim.open',
      'risk.claim.progress',
      'risk.claim.decide',
      'risk.claim.read',
      'risk.fraud-signal.read',
    ]);
    for (const row of PERMISSION_TABLE) {
      expect(isPermissionDefinition(row.permission)).toBe(true);
      expect(row.key).toMatch(/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*){1,2}$/);
      expect(row.permission.owner).toBe(TRUST_RISK_PERMISSION_OWNER);
      expect(row.holder).toBe(INTENDED_HOLDER);
      expect(row.holder).toBe('platform_admin');
    }
    // two segments for the Wave 1 keys; the risk.* keys have three
    expect(
      PERMISSION_TABLE.map((row) => row.key).filter((key) => key.split('.').length === 3),
    ).toEqual([
      'risk.finding.read',
      'risk.finding.record',
      'risk.eligibility-block.create',
      'risk.eligibility-block.clear',
      'risk.eligibility-block.read',
      'risk.manual-override.create',
      'risk.manual-override.read',
      'risk.incident.open',
      'risk.incident.read',
      'risk.complaint.open',
      'risk.complaint.advance',
      'risk.complaint.read',
      'risk.claim.open',
      'risk.claim.progress',
      'risk.claim.decide',
      'risk.claim.read',
      'risk.fraud-signal.read',
    ]);
    expect(TRUST_RISK_PERMISSIONS).toEqual(PERMISSION_TABLE.map((row) => row.permission));
    expect(new Set(TRUST_RISK_PERMISSIONS.map((permission) => permission.key)).size).toBe(28);
  });

  test('name resource types in the identity.permissions grammar, or none (R17)', () => {
    for (const row of PERMISSION_TABLE) {
      if (row.resourceType === null) continue;
      expect(TRUST_RISK_RESOURCE_TYPES).toContain(row.resourceType);
      expect(row.resourceType).toMatch(/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/);
    }
    expect(
      PERMISSION_TABLE.filter((row) => row.resourceType === null).map((row) => row.key),
    ).toEqual([
      'policy-version.create',
      'policy-version.read',
      'policy.preview',
      'retention-hold.place',
      'retention-hold.read',
      'risk.finding.read',
      'risk.finding.record',
      'risk.eligibility-block.create',
      'risk.eligibility-block.read',
      'risk.manual-override.create',
      'risk.manual-override.read',
      'risk.incident.open',
      'risk.incident.read',
      'risk.complaint.open',
      'risk.complaint.advance',
      'risk.complaint.read',
      'risk.claim.open',
      'risk.claim.progress',
      'risk.claim.decide',
      'risk.claim.read',
      'risk.fraud-signal.read',
    ]);
  });

  test('every administrator command and query declares exactly the permission of its table row', () => {
    const descriptors = Object.values(ALL);
    expect(descriptors.map((descriptor) => descriptor.name).sort()).toEqual(
      PERMISSION_TABLE.flatMap((row) => row.operations).sort(),
    );
    for (const descriptor of descriptors) {
      const row = PERMISSION_TABLE.find((entry) => entry.operations.includes(descriptor.name));
      expect(row, descriptor.name).toBeDefined();
      expect(descriptor.permission, descriptor.name).toBe(row?.permission);
      const resource = descriptor.resource(REQUEST);
      if (row?.resourceType === null) {
        expect(resource, descriptor.name).toBeUndefined();
      } else {
        expect(resource, descriptor.name).toEqual({ type: row?.resourceType, id: ID });
      }
      expect(Object.isFrozen(descriptor), descriptor.name).toBe(true);
    }
  });

  test('a resource request with a malformed id is a TypeError, never an unbound resource', () => {
    expect(() => ALL.validate.resource({ versionId: 'not-a-uuid' } as never)).toThrow(TypeError);
    expect(() => ALL.release.resource({ holdId: 42 } as never)).toThrow(TypeError);
    expect(() => ALL.getDecision.resource({} as never)).toThrow(TypeError);
  });
});
