import { money } from '@fixora/money';
import { NEVER_CANCELLED } from '@fixora/platform-adapters';
import { APP_ENVIRONMENTS, SecretValue } from '@fixora/platform-config';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { composeStripePaymentPorts } from './compose.js';
import {
  PAYMENT_ENVIRONMENTS,
  PRODUCTION_PAYMENT_APPROVAL,
  productionProvider,
} from './environments.js';
import { UNPROVEN_PAYMENT_CASES } from './unproven-cases.js';

const APPROVED = { record: 'docs/01-business/founder-decisions/some-decision.md' };

/** ADR-0021 SC-10, amendment of 2026-12-29: what each environment may do is code, never configuration. */
describe('the payment provider of each environment', () => {
  test('nothing is switched on anywhere: no company account, no payout, no raise', () => {
    // switching any of them on is a reviewed change with its decision record: onboarding (P2-O4),
    // payouts (G-COM-002-8), raises (G-HO-013-H5-2)
    expect(Object.keys(PAYMENT_ENVIRONMENTS).sort()).toEqual([...APP_ENVIRONMENTS].sort());
    for (const env of APP_ENVIRONMENTS) {
      expect(PAYMENT_ENVIRONMENTS[env], env).toMatchObject({
        payeeOnboarding: null,
        payouts: 'withheld',
        holdRaises: 'withheld',
      });
    }
  });

  test('no environment raises a hold while a case of a raise is unproven (G-HO-013-H5-2)', () => {
    // a raise that arrived while its answer and its report were lost could not be told apart from one that did not
    const unproven = UNPROVEN_PAYMENT_CASES.filter((one) =>
      one.case.startsWith('adjustAuthorization: '),
    );
    const raising = APP_ENVIRONMENTS.filter(
      (env) => PAYMENT_ENVIRONMENTS[env].holdRaises !== 'withheld',
    );
    expect(unproven.length === 0 ? [] : raising).toEqual([]);
  });

  test('Development and Staging take test keys only; Production may select no provider', () => {
    const rules = APP_ENVIRONMENTS.map((env) => {
      const { provider, keys } = PAYMENT_ENVIRONMENTS[env];
      return [env, provider, keys];
    });
    expect(rules).toEqual([
      ['development', 'allowed', 'test'],
      ['staging', 'allowed', 'test'],
      ['production', 'refused', 'live'],
    ]);
    expect(PRODUCTION_PAYMENT_APPROVAL).toBeNull();
  });

  test('only an approval that names a decision record opens Production', () => {
    expect(productionProvider(null, [])).toBe('refused');
    for (const record of ['', 'yes', 'docs/adr/some-record.md', '../founder-decisions/x.md']) {
      expect(productionProvider({ record }, []), record).toBe('refused');
    }
    expect(productionProvider(APPROVED, [])).toBe('allowed');
  });

  test('no approval opens Production while one payment case is unproven, and today some are', () => {
    expect(productionProvider(APPROVED, UNPROVEN_PAYMENT_CASES.slice(0, 1))).toBe('refused');
    // the row of Production is made with the list as it is
    expect(UNPROVEN_PAYMENT_CASES.length).toBeGreaterThan(0);
    expect(productionProvider(APPROVED)).toBe('refused');
  });

  test('no row can be changed while the service runs', () => {
    expect(Object.isFrozen(PAYMENT_ENVIRONMENTS)).toBe(true);
    for (const env of APP_ENVIRONMENTS)
      expect(Object.isFrozen(PAYMENT_ENVIRONMENTS[env])).toBe(true);
  });
});

describe('the ports of a deployable', () => {
  // built from parts, so no line of this file looks like a key to the secret scanner
  const secret = new SecretValue(['rk', 'test', 'Fixture1234'].join('_'));
  const context = { correlationId: 'test-correlation', cancellation: NEVER_CANCELLED };
  const operationId = '00000000-0000-4000-8000-00000000000a';
  const usd = money(100n, 'USD');
  afterEach(() => vi.restoreAllMocks());

  test('Production composes none, also when the settings let it through', () => {
    expect(() => composeStripePaymentPorts(secret, 'production')).toThrow(/production/);
  });

  test('Development and Staging compose them with the three parts refused before any send', async () => {
    const sent = vi.spyOn(globalThis, 'fetch');
    for (const env of ['development', 'staging'] as const) {
      const { gateway, payouts } = composeStripePaymentPorts(secret, env);
      const calls = [
        payouts.onboardPayee({ operationId, payeeOrganizationId: operationId }, context),
        payouts.createOnboardingAddress({ payeeReference: 'acct_Fx0000000001' }, context),
        payouts.createPayout(
          { operationId, payeeReference: 'acct_Fx0000000001', amount: usd },
          context,
        ),
        gateway.adjustAuthorization(
          { operationId, authorizationReference: 'acct_Fx0000000001/pi_Fx0000000001', amount: usd },
          context,
        ),
      ];
      for (const call of calls) {
        await expect(call, env).rejects.toMatchObject({ code: 'PROVIDER_REJECTED' });
      }
    }
    expect(sent).not.toHaveBeenCalled();
  });
});
