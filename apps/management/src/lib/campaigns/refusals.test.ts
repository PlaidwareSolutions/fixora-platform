import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ApiFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { CAMPAIGN_CODES, CAMPAIGN_FIELDS, campaignCopy, campaignRefusalOf } from './refusals';

const ROOT = join(import.meta.dirname, '..', '..', '..', '..', '..');
const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');

const ROUTES = [
  'listCampaigns',
  'listAudiences',
  'createCampaign',
  'getCampaign',
  'createCampaignVersion',
  'validateCampaign',
  'scheduleCampaign',
  'startCampaignRun',
  'pauseCampaign',
  'completeCampaign',
  'getCampaignRun',
  'createSegment',
] as const;

function codesOf(operationId: string): string[] {
  const at = contract.indexOf(`      operationId: ${operationId}\n`);
  expect(at, operationId).toBeGreaterThan(0);
  // the operation's own block: up to the next operation, of this path or of the next
  const ends = [
    contract.indexOf('\n  /api/', at),
    contract.indexOf('operationId:', at + 20),
  ].filter((end) => end !== -1);
  const block = contract.slice(at, Math.min(...ends));
  const list = block.slice(block.indexOf('x-fixora-error-codes:'));
  return [...list.matchAll(/^ {8}- ([A-Z_]+)$/gm)].map((m) => m[1] ?? '');
}

const api = (code: string, details: Record<string, unknown> = {}): ApiFailure => ({
  kind: 'api',
  status: 409,
  code,
  message: 'SERVER PROSE',
  retryable: false,
  details,
  correlationId: 'ref-1',
});

describe('the campaign and audience refusals (FIX-MGMT-010 D-12)', () => {
  it('maps every Growth code the twelve routes declare, and no other (B5)', () => {
    const declared = [
      ...new Set(ROUTES.flatMap(codesOf).filter((code) => code.startsWith('GROWTH_'))),
    ];
    expect(Object.keys(CAMPAIGN_CODES).sort()).toEqual(declared.sort());
    expect(declared.length).toBe(19);
  });

  it('every refusal has its own words, and none shows the server prose', () => {
    const titles = new Set<string>();
    for (const code of Object.keys(CAMPAIGN_CODES)) {
      const refusal = campaignRefusalOf(api(code));
      const copy = campaignCopy(refusal.id);
      expect(copy.title, code).not.toBe('');
      expect(`${copy.title} ${copy.body}`, code).not.toContain('SERVER PROSE');
      titles.add(copy.title);
    }
    expect(titles.size).toBe(Object.keys(CAMPAIGN_CODES).length);
    const unknown = campaignRefusalOf(api('UNKNOWN_CODE'));
    expect(unknown).toMatchObject({ id: 'refused', effect: 'keep', reference: 'ref-1' });
    expect(campaignCopy(unknown.id).title).not.toBe('');
  });

  it('the second-person refusals keep the screen and say who must act (OD-W9-06)', () => {
    const drafter = campaignRefusalOf(api('GROWTH_APPROVER_IS_DRAFTER'));
    expect(drafter).toMatchObject({ id: 'approver_is_drafter', effect: 'keep' });
    expect(campaignCopy(drafter.id).body).toContain('Another administrator must approve it');
    expect(campaignRefusalOf(api('GROWTH_DRAFTER_UNKNOWN')).effect).toBe('keep');
    expect(campaignCopy('attribute_gated').body).toContain('until the legal review is done');
  });

  it('a campaign that moved since it was read is read again', () => {
    for (const code of [
      'GROWTH_WRITE_CONFLICT',
      'GROWTH_CAMPAIGN_NOT_DRAFT',
      'GROWTH_CAMPAIGN_VERSION_IMMUTABLE',
      'GROWTH_INVALID_STATE_TRANSITION',
      'GROWTH_PRECONDITION_NOT_MET',
      'GROWTH_CAMPAIGN_NOT_FOUND',
      'VERSION_CONFLICT',
    ]) {
      expect(campaignRefusalOf(api(code)).effect, code).toBe('refetch');
    }
    expect(campaignRefusalOf(api('GROWTH_REQUEST_INVALID')).effect).toBe('keep');
  });

  it('reads only the closed field names of a request refusal', () => {
    const refusal = campaignRefusalOf(
      api('GROWTH_REQUEST_INVALID', {
        fields: ['scheduled_for', 'secret_field', 'attribute_value'],
      }),
    );
    expect(refusal.fields).toEqual(['attribute_value', 'scheduled_for']);
    expect(campaignRefusalOf(api('GROWTH_REQUEST_INVALID', { fields: 'reason' })).fields).toEqual(
      [],
    );
    expect(CAMPAIGN_FIELDS).toContain('expected_version');
  });
});
