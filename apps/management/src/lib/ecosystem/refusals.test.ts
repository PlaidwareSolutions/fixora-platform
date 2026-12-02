import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ApiFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { FORWARDED_OPERATION_IDS } from '../server/forwarded-operations';
import { ECOSYSTEM_CODES, ecosystemCopy, ecosystemRefusalOf } from './refusals';

const ROOT = join(import.meta.dirname, '..', '..', '..', '..', '..');
const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');

/** The Ecosystem operations this screen calls (the forwarded list from listPartners to resolveAttentionItem). */
const ROUTES = FORWARDED_OPERATION_IDS.slice(
  FORWARDED_OPERATION_IDS.indexOf('listPartners'),
  FORWARDED_OPERATION_IDS.indexOf('resolveAttentionItem') + 1,
);
const READS = new Set([
  'listPartners',
  'listIntegrations',
  'listAttentionItems',
  'getPartnerEntitlementsV2',
  'getIntegrationStatus',
]);

function codesOf(operationId: string): string[] {
  const at = contract.indexOf(`      operationId: ${operationId}\n`);
  expect(at, operationId).toBeGreaterThan(-1);
  const block = contract.slice(at, contract.indexOf('\n  /api/', at));
  const list = block.slice(block.indexOf('x-fixora-error-codes:'));
  return [...list.matchAll(/^ {8}- ([A-Z_]+)$/gm)].map((m) => m[1] ?? '');
}

const api = (code: string, status = 409): ApiFailure => ({
  kind: 'api',
  status,
  code,
  message: 'SERVER PROSE',
  retryable: false,
  details: {},
  correlationId: 'ref-1',
});

describe('the Ecosystem refusals (FIX-MGMT-009 D-12)', () => {
  it('the routes are the twenty Ecosystem operations the screen calls', () => {
    expect(ROUTES).toHaveLength(20);
  });

  it('maps every ECOSYSTEM_ and INTEGRATION_ code the called routes declare, and no other', () => {
    const declared = [
      ...new Set(ROUTES.flatMap(codesOf).filter((c) => /^(ECOSYSTEM|INTEGRATION)_/.test(c))),
    ];
    expect(declared.length).toBeGreaterThan(10);
    expect(Object.keys(ECOSYSTEM_CODES).sort()).toEqual(declared.sort());
  });

  it('every command route declares the recent sign-in refusal (a power action, AC-3)', () => {
    for (const id of ROUTES.filter((r) => !READS.has(r))) {
      expect(codesOf(id), id).toContain('AUTH_RECENT_SIGN_IN_REQUIRED');
    }
  });

  it('a refused destination keeps what was typed and names the stable code (AC-4)', () => {
    expect(ecosystemRefusalOf(api('INTEGRATION_ENDPOINT_REFUSED', 422))).toEqual({
      id: 'endpoint_refused',
      effect: 'keep',
      reference: 'ref-1',
    });
    expect(ecosystemCopy('endpoint_refused').title).toContain('INTEGRATION_ENDPOINT_REFUSED');
  });

  it('a record that moved reads again; nothing is resent', () => {
    for (const code of [
      'ECOSYSTEM_WRITE_CONFLICT',
      'ECOSYSTEM_INVALID_STATE_TRANSITION',
      'ECOSYSTEM_PRECONDITION_NOT_MET',
      'ECOSYSTEM_INTEGRATION_NOT_FOUND',
      'ECOSYSTEM_ATTENTION_ITEM_RESOLVED',
      'ECOSYSTEM_DELIVERY_NOT_PERMITTED',
      'VERSION_CONFLICT',
    ]) {
      expect(ecosystemRefusalOf(api(code)).effect, code).toBe('refetch');
    }
  });

  it('the recent sign-in refusal is the step-up', () => {
    expect(ecosystemRefusalOf(api('AUTH_RECENT_SIGN_IN_REQUIRED', 401))).toMatchObject({
      id: 'recent_sign_in',
      effect: 'step_up',
    });
  });

  it('an unknown code is refused with the reference (deny by default)', () => {
    expect(ecosystemRefusalOf(api('SOMETHING_NEW'))).toMatchObject({
      id: 'refused',
      effect: 'keep',
      reference: 'ref-1',
    });
  });

  it('every refusal has its own text and none repeats the server prose', () => {
    for (const { id } of Object.values(ECOSYSTEM_CODES)) {
      const copy = ecosystemCopy(id);
      expect(copy.title.length, id).toBeGreaterThan(0);
      expect(copy.body).not.toContain('SERVER PROSE');
    }
  });
});
