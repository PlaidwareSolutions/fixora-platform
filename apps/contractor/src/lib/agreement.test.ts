import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { AGREEMENT_STATUS_COPY, LEGAL_NAME_MAX, acceptedAt, legalNameProblem } from './agreement';

/** The statuses the contract lists, read from the OpenAPI document so a new value fails here. */
function contractStatuses(): string[] {
  const text = readFileSync(
    resolve(import.meta.dirname, '../../../../contracts/api/openapi.yaml'),
    'utf8',
  );
  const start = text.indexOf('    ContractorAgreementResponse:');
  const block = text.slice(start, text.indexOf('    TechnicianResponse:', start));
  const status = block.slice(block.indexOf('        status:'));
  return [
    ...status.slice(0, status.indexOf('active_version_label')).matchAll(/- ([A-Z_]+)$/gm),
  ].map((match) => match[1] ?? '');
}

describe('agreement copy (FIX-CON-002 D-5)', () => {
  it('has copy for every status the contract lists, and none the contract does not', () => {
    const statuses = contractStatuses();
    expect(statuses).toEqual(['NOT_AVAILABLE', 'PENDING', 'ACCEPTED']);
    expect(Object.keys(AGREEMENT_STATUS_COPY).sort()).toEqual([...statuses].sort());
  });

  it('states no agreement term, classification or legal consequence (OD-W3-01 is open)', () => {
    const all = Object.values(AGREEMENT_STATUS_COPY)
      .map((copy) => `${copy.title} ${copy.body}`)
      .join(' ');
    expect(all).not.toMatch(
      /independent|employee|employment|1099|W-?2|liab|indemn|arbitrat|binding|terms and conditions|legally/i,
    );
  });
});

describe('the legal name rules (a convenience; the server decides)', () => {
  it('refuses blank, over-long and control characters, and accepts a plain name', () => {
    expect(legalNameProblem('   ')).toBeDefined();
    expect(legalNameProblem('x'.repeat(LEGAL_NAME_MAX + 1))).toBeDefined();
    expect(legalNameProblem('Acme\u0007 LLC')).toBeDefined();
    expect(legalNameProblem('  Acme Plumbing LLC  ')).toBeUndefined();
    expect(legalNameProblem('x'.repeat(LEGAL_NAME_MAX))).toBeUndefined();
  });

  it("writes the moment of an acceptance in the viewer's own zone, named, so the day is theirs", () => {
    const before = process.env.TZ;
    try {
      expect(acceptedAt('2026-11-10T02:30:00.000Z')).toBe('Nov 10, 2026, 2:30 AM UTC');
      process.env.TZ = 'America/Chicago';
      expect(acceptedAt('2026-11-10T02:30:00.000Z')).toBe('Nov 9, 2026, 8:30 PM CST');
    } finally {
      process.env.TZ = before;
    }
    expect(acceptedAt('not a date')).toBe('an unknown date');
  });
});
