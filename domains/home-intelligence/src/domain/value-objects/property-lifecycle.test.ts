import { describe, expect, test } from 'vitest';

import { PROPERTY_STATUSES } from '../aggregates/property.js';
import { INITIAL_PROPERTY_STATUS, propertyTransition } from './property-lifecycle.js';

describe('FIX-HOME-003 D1, D2 and D11: the Property lifecycle table', () => {
  test('AC-01: the 9 (from, to) pairs', () => {
    const table = Object.fromEntries(
      PROPERTY_STATUSES.flatMap((from) =>
        PROPERTY_STATUSES.map((to) => {
          const transition = propertyTransition(from, to);
          return [`${from}->${to}`, transition.ok ? transition.kind : transition.refusal];
        }),
      ),
    );
    expect(table).toEqual({
      'DRAFT->DRAFT': 'unchanged',
      'DRAFT->ACTIVE': 'activate',
      'DRAFT->ARCHIVED': 'archive',
      'ACTIVE->DRAFT': 'invalid',
      'ACTIVE->ACTIVE': 'unchanged',
      'ACTIVE->ARCHIVED': 'archive',
      'ARCHIVED->DRAFT': 'archived',
      'ARCHIVED->ACTIVE': 'archived',
      'ARCHIVED->ARCHIVED': 'archived',
    });
  });

  test('a property is created DRAFT; the results are frozen', () => {
    expect(INITIAL_PROPERTY_STATUS).toBe('DRAFT');
    expect(Object.isFrozen(propertyTransition('DRAFT', 'ACTIVE'))).toBe(true);
  });
});
