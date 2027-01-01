import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { CONFIG_CODES, configRefusalCopy, configRefusalOf } from './refusals';

const contract = readFileSync(
  join(import.meta.dirname, '..', '..', '..', '..', '..', 'contracts', 'api', 'openapi.yaml'),
  'utf8',
);
const refusal = (code: string) =>
  configRefusalOf({
    kind: 'api',
    status: 409,
    code,
    message: 'SERVER PROSE',
    retryable: false,
    details: {},
    correlationId: 'ref-1',
  });

describe('the refusals of the support contact page (FIX-MGMT-008 Part 2)', () => {
  it('has words for every code the contract names, and for no other', () => {
    const declared = new Set(contract.match(/(?<= {8}- )BUSINESS_SETTING_[A-Z_]+/g));
    expect(Object.keys(CONFIG_CODES).sort()).toEqual([...declared].sort());
  });

  it('every one says what happened and the next step, and none shows the server prose', () => {
    for (const code of [...Object.keys(CONFIG_CODES), 'VERSION_CONFLICT']) {
      const copy = configRefusalCopy(refusal(code));
      expect(copy.body, code).toMatch(/^Nothing was (changed|saved)\..* Next: /);
      expect(`${copy.title} ${copy.body}`, code).not.toContain('SERVER PROSE');
    }
  });
});
