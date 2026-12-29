import { describe, expect, it } from 'vitest';

import { type PolicySummary, authorableParameters } from './use-policies';

const policy = (overrides: Partial<PolicySummary> = {}): PolicySummary => ({
  name: 'trust-risk.x',
  owner: 'trust-risk',
  declared: true,
  registered: true,
  active_versions: [],
  parameters: { limit: 'integer', on: 'boolean' },
  trade_scopes: false,
  ...overrides,
});

describe('authorableParameters (FIX-MGMT-004 D-4)', () => {
  it('offers the declared kinds', () => {
    expect(authorableParameters(policy())).toEqual({ limit: 'integer', on: 'boolean' });
    expect(authorableParameters(policy({ parameters: {} }))).toEqual({});
  });

  it('fails closed: not declared, no parameters, or a kind this screen does not know', () => {
    expect(authorableParameters(policy({ declared: false }))).toBeUndefined();
    expect(authorableParameters(policy({ parameters: null }))).toBeUndefined();
    expect(authorableParameters(policy({ parameters: { limit: 'decimal' } }))).toBeUndefined();
  });
});
