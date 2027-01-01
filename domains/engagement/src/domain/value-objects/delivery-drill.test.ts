import { describe, expect, test } from 'vitest';

import { deliveryDrillAllowedIn, deliveryDrillFrom } from './delivery-drill.js';

/** FIX-VS-010 plan section 12: the setting of the delivery failure drill. */
const PERSON = '00000000-0000-4000-8000-00000000d211';

describe('the setting of the delivery drill', () => {
  test('absent or empty is off in every environment, Production included', () => {
    for (const environment of ['development', 'staging', 'production', 'preview']) {
      expect(deliveryDrillFrom(undefined, environment)).toBeUndefined();
      expect(deliveryDrillFrom('', environment)).toBeUndefined();
    }
  });

  test('it names one person in Development and Staging', () => {
    for (const environment of ['development', 'staging']) {
      expect(deliveryDrillFrom(PERSON, environment)).toEqual({
        environment,
        recipientUserId: PERSON,
      });
    }
  });

  test('any value is refused in Production and in an environment nobody listed', () => {
    for (const environment of ['production', 'preview', 'Staging', '', 'toString']) {
      expect(deliveryDrillAllowedIn(environment), environment).toBe(false);
      for (const value of [PERSON, 'off', ' ']) {
        expect(() => deliveryDrillFrom(value, environment), environment).toThrow(
          /ENGAGEMENT_DELIVERY_DRILL_RECIPIENT must be empty in this environment/,
        );
      }
    }
    expect(deliveryDrillAllowedIn(undefined)).toBe(false);
  });

  test('a list, a wildcard, a word and an address are refused, and the refusal never repeats the value', () => {
    for (const value of [`${PERSON},${PERSON}`, '*', 'everybody', 'a@example.test', ' ']) {
      expect(() => deliveryDrillFrom(value, 'staging')).toThrow(TypeError);
      expect(() => deliveryDrillFrom(value, 'staging')).toThrow(
        /^ENGAGEMENT_DELIVERY_DRILL_RECIPIENT must be one user id \(a uuid\)$/,
      );
    }
  });
});
