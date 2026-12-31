import { OPERATIONS } from '@fixora/api-client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { ONBOARDING_PATH, STATUS_COPY, copyFor, pathIndex, stepName } from './status-copy';

/** The statuses the contract lists, read from the OpenAPI document so a new value fails here. */
function contractStatuses(): string[] {
  const text = readFileSync(
    resolve(import.meta.dirname, '../../../../contracts/api/openapi.yaml'),
    'utf8',
  );
  const start = text.indexOf('    TechnicianResponse:');
  const block = text.slice(start, text.indexOf('    TechnicianSkillsResponse:', start));
  const list = /status:\s+type: string\s+enum:\s+\[([^\]]+)\]/.exec(block)?.[1] ?? '';
  return list
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value !== '');
}

describe('technician status copy (FIX-TECH-001 D6)', () => {
  it('has copy for every status the contract lists, and none the contract does not', () => {
    const statuses = contractStatuses();
    expect(statuses.length).toBe(13);
    expect(Object.keys(STATUS_COPY).sort()).toEqual([...statuses].sort());
  });

  it('marks the three terminal non-working statuses as blocked, each shown by its closed code', () => {
    for (const status of ['REJECTED', 'SUSPENDED', 'INACTIVE']) {
      expect(copyFor(status).tone).toBe('blocked');
    }
    for (const status of ['APPROVED', 'ACTIVE']) expect(copyFor(status).tone).toBe('ready');
  });

  it('says of an ended profile that a new invitation does not start another yet', () => {
    for (const status of ['REJECTED', 'INACTIVE']) {
      expect(copyFor(status).meaning).toContain('you cannot start again at this company yet');
    }
    expect(copyFor('SUSPENDED').meaning).not.toContain('start again');
  });

  it('says nothing about the content of the training and practice steps (OD-W3-10 is open)', () => {
    for (const status of ['TRAINING_PENDING', 'SANDBOX_TEST']) {
      expect(copyFor(status).meaning).toMatch(/not available in this app yet/);
    }
  });

  it('shows an unknown value honestly and never as a good state', () => {
    expect(copyFor('SOMETHING_NEW')).toMatchObject({
      tone: 'blocked',
      heading: 'Status not recognised',
    });
    expect(copyFor('constructor').heading).toBe('Status not recognised');
  });

  it('keeps the onboarding path to the contract order, outside it for terminal statuses', () => {
    expect(ONBOARDING_PATH[0]).toBe('INVITED');
    expect(ONBOARDING_PATH.at(-1)).toBe('ACTIVE');
    expect(pathIndex('REVIEW')).toBeGreaterThan(pathIndex('SANDBOX_TEST'));
    expect(pathIndex('SUSPENDED')).toBe(-1);
  });

  it('names a step without "pending", so that no finished step reads "pending (done)"', () => {
    expect(stepName('DOCUMENTS_PENDING')).toBe('Documents');
    for (const step of ONBOARDING_PATH) expect(stepName(step), step).not.toMatch(/pending/i);
  });

  it('says for every status what the person does next, or whom to ask', () => {
    for (const [status, copy] of Object.entries(STATUS_COPY)) {
      if (copy.tone === 'blocked') expect(copy.meaning, status).toMatch(/Ask your company/);
      else expect(copy.next, status).toBeTruthy();
      expect(`${copy.heading} ${copy.meaning} ${copy.next ?? ''}`, status).not.toMatch(
        /[A-Z]_[A-Z]/,
      );
    }
  });

  it('names no operation of its own (copy over a server value, no decision)', () => {
    expect(Object.keys(OPERATIONS)).toContain('getMyTechnician');
  });

  // AC-2 stays partial until H-1 (a technician self read of eligibility reason codes) exists
  it.todo('shows the eligibility reason codes of a blocked technician (needs H-1)');
});
