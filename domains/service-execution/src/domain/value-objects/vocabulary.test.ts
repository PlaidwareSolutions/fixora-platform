import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  EVIDENCE_DELETION_STATUSES,
  EVIDENCE_KINDS,
  EVIDENCE_PROCESSING_STATUSES,
  EVIDENCE_RETENTION_POLICIES,
  FINDING_SOURCE_TYPES,
  OPERATION_AGGREGATES,
  SCOPE_CHANGE_DECISIONS,
  SCOPE_CHANGE_STATUSES,
  WORK_ORDER_STATES,
  isEvidenceDeletionStatus,
  isEvidenceKind,
  isEvidenceProcessingStatus,
  isEvidenceRetentionPolicy,
  isFindingSourceType,
  isOperationAggregate,
  isScopeChangeDecision,
  isScopeChangeStatus,
  isWorkOrderState,
} from './vocabulary.js';

const repositoryRoot = new URL('../../../../../', import.meta.url);
const read = (path: string): string =>
  readFileSync(fileURLToPath(new URL(path, repositoryRoot)), 'utf8');
const specification = read('docs/04-domains/06-service-execution.md');
const dataArchitecture = read('docs/05-platform/data-architecture.md');

/** The upper-case state names of specification section 5, read from its code block. */
function section5States(): string[] {
  const section = specification.slice(
    specification.indexOf('# 5. State Machines'),
    specification.indexOf('# 6. Non-Negotiable Invariants'),
  );
  const block = section.slice(section.indexOf('```text') + 7, section.lastIndexOf('```'));
  return [...new Set(block.split(/[^A-Z_]+/).filter((token) => /^[A-Z][A-Z_]+$/.test(token)))];
}

describe('the closed vocabularies (FIX-SVC-001 D-4, D-6, D-8, D-13, D-16)', () => {
  test('the work-order states equal the states of specification section 5, both blocks, no more and no fewer', () => {
    const states = section5States();
    expect(states).toHaveLength(15);
    expect([...WORK_ORDER_STATES].sort()).toEqual(states.sort());
  });

  test('the scope-change statuses are the branch outcomes; a decision never writes PENDING', () => {
    expect([...SCOPE_CHANGE_STATUSES]).toEqual(['PENDING', 'APPROVED', 'REJECTED']);
    expect([...SCOPE_CHANGE_DECISIONS]).toEqual(['APPROVED', 'REJECTED']);
    for (const decision of SCOPE_CHANGE_DECISIONS) {
      expect(specification).toContain(`SCOPE_CHANGE_${decision}`);
    }
  });

  test('a finding has one source type, TECHNICIAN_CONFIRMED, a Data Architecture section 8 type (invariant 1)', () => {
    expect([...FINDING_SOURCE_TYPES]).toEqual(['TECHNICIAN_CONFIRMED']);
    expect(dataArchitecture).toMatch(/^TECHNICIAN_CONFIRMED$/m);
  });

  test('the evidence kinds are the four work-order prefixes of Data Architecture section 16', () => {
    for (const kind of EVIDENCE_KINDS) {
      const prefix = kind.toLowerCase().replaceAll('_', '-');
      expect(dataArchitecture).toContain(`work-orders/{work_order_id}/${prefix}/`);
    }
    expect(dataArchitecture.match(/work-orders\/\{work_order_id\}\/[a-z-]+\//g)).toHaveLength(
      EVIDENCE_KINDS.length,
    );
  });

  test('the evidence retention policy is one named placeholder with no duration (OD-W5-11)', () => {
    expect([...EVIDENCE_RETENTION_POLICIES]).toEqual(['SERVICE_RETENTION_UNDECIDED']);
  });

  test('every list is unique and its guard accepts exactly its members', () => {
    const lists = [
      [WORK_ORDER_STATES, isWorkOrderState],
      [SCOPE_CHANGE_STATUSES, isScopeChangeStatus],
      [SCOPE_CHANGE_DECISIONS, isScopeChangeDecision],
      [FINDING_SOURCE_TYPES, isFindingSourceType],
      [EVIDENCE_KINDS, isEvidenceKind],
      [EVIDENCE_PROCESSING_STATUSES, isEvidenceProcessingStatus],
      [EVIDENCE_DELETION_STATUSES, isEvidenceDeletionStatus],
      [EVIDENCE_RETENTION_POLICIES, isEvidenceRetentionPolicy],
      [OPERATION_AGGREGATES, isOperationAggregate],
    ] as const;
    for (const [values, guard] of lists) {
      expect(new Set(values).size).toBe(values.length);
      expect(Object.isFrozen(values)).toBe(true);
      for (const value of values) expect(guard(value)).toBe(true);
      expect(guard('NOT_A_MEMBER')).toBe(false);
      expect(guard(undefined)).toBe(false);
    }
  });
});
