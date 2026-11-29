import { describe, expect, test } from 'vitest';

import {
  SCRIPTED_PARTNER_ADAPTER_KEY,
  TEST_RECEIVER_PARTNER,
  assertPartnerComposition,
} from './composition.js';

/** FIX-ECO-006 plan D-14; OD-W10-03 A: the scripted partner and the test receiver never in Production. */
describe('assertPartnerComposition', () => {
  test('a Production composition naming the scripted partner or the test receiver fails at start', () => {
    expect(() => {
      assertPartnerComposition('production', [SCRIPTED_PARTNER_ADAPTER_KEY]);
    }).toThrow(/never composed in production/);
    expect(() => {
      assertPartnerComposition('production', ['acme', TEST_RECEIVER_PARTNER]);
    }).toThrow(/never composed in production/);
  });

  test('Development and Staging may compose them; Production may compose other names', () => {
    for (const environment of ['development', 'staging'] as const) {
      expect(() => {
        assertPartnerComposition(environment, [
          SCRIPTED_PARTNER_ADAPTER_KEY,
          TEST_RECEIVER_PARTNER,
        ]);
      }).not.toThrow();
    }
    expect(() => {
      assertPartnerComposition('production', []);
    }).not.toThrow();
  });

  test('an unknown environment or a malformed list is refused', () => {
    expect(() => {
      assertPartnerComposition('prod' as never, []);
    }).toThrow(TypeError);
    expect(() => {
      assertPartnerComposition('staging', [1] as never);
    }).toThrow(TypeError);
  });

  test('a name outside the label grammar is refused, so no spelling slips past the Production refusal (review R-5)', () => {
    for (const name of [
      'Scripted-Partner',
      'scripted-partner ',
      ' scripted-partner',
      'scripted_partner',
      'fixora-test-receiver\n',
      '',
      '-x',
      'a'.repeat(65),
    ]) {
      expect(() => {
        assertPartnerComposition('production', [name]);
      }, JSON.stringify(name)).toThrow(TypeError);
    }
    expect(() => {
      assertPartnerComposition('staging', ['a'.repeat(64)]);
    }).not.toThrow();
  });

  test('the two labels are the plan names', () => {
    expect([SCRIPTED_PARTNER_ADAPTER_KEY, TEST_RECEIVER_PARTNER]).toEqual([
      'scripted-partner',
      'fixora-test-receiver',
    ]);
  });
});
