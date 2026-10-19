import { describe, expect, test } from 'vitest';

import { ProviderFailure, isProviderFailure } from './index.js';
import type { ProviderFailureState } from './index.js';

describe('sanitized provider failures', () => {
  test.each(['unavailable', 'rejected', 'outcome-unknown', 'faulty'] as const)(
    '%s is immutable and derives retryability',
    (kind) => {
      const error = new ProviderFailure({ provider: 'example', operation: 'quote.create', kind });
      expect(error).toBeInstanceOf(Error);
      expect(error.retryable).toBe(kind === 'unavailable');
      expect(error.notApplied).toBe(false);
      expect(error.causeCategory).toBe('none');
      expect(Object.isFrozen(error)).toBe(true);
      expect(isProviderFailure(error)).toBe(true);
      expect(isProviderFailure(Object.fromEntries(Object.entries(error)))).toBe(false);
      expect(isProviderFailure(Object.create(ProviderFailure.prototype))).toBe(false);
      expect(error).not.toHaveProperty('cause');
    },
  );

  test.each(['', 'bad label', 'https://vendor.example', 'A', 'x'.repeat(65), 'a..b', 'a-'])(
    'rejects invalid label %s',
    (provider) => {
      expect(() => new ProviderFailure({ provider, operation: 'read', kind: 'faulty' })).toThrow(
        TypeError,
      );
    },
  );

  test.each([
    null,
    {},
    { kind: 'other' },
    { kind: 'faulty', notApplied: false },
    { kind: 'outcome-unknown', notApplied: true },
    { kind: 'faulty', then: () => undefined },
    {
      get kind() {
        throw new Error('private');
      },
    },
  ])('rejects invalid state without retaining input', (state) => {
    const init = Object.create(state, {
      provider: { value: 'example' },
      operation: { value: 'read' },
    }) as { provider: string; operation: string } & ProviderFailureState;
    expect(() => new ProviderFailure(init)).toThrow('invalid provider failure arguments');
  });

  test('raw cause and extra fields are never copied', () => {
    const init = {
      provider: 'example',
      operation: 'read',
      kind: 'faulty' as const,
      cause: new Error('private payload'),
      payload: 'private payload',
    };
    const error = new ProviderFailure(init);
    expect(JSON.stringify(error)).not.toContain('private payload');
    expect(error.stack).not.toContain('private payload');
    expect(error.message).toBe('provider "example" operation "read" failed: faulty');
  });
});
