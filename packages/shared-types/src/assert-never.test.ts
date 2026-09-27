import { describe, expect, test } from 'vitest';

import { assertNever } from './assert-never.js';

type Light = 'red' | 'amber' | 'green';

function describeLight(light: Light): string {
  switch (light) {
    case 'red':
      return 'stop';
    case 'amber':
      return 'prepare';
    case 'green':
      return 'go';
    default:
      return assertNever(light);
  }
}

describe('assertNever', () => {
  test('is unreachable when a union is handled exhaustively', () => {
    expect(describeLight('red')).toBe('stop');
    expect(describeLight('green')).toBe('go');
  });

  test('throws with the offending value when reached at runtime', () => {
    expect(() => assertNever('blue' as never)).toThrow('Unhandled value: blue');
    expect(() => assertNever('blue' as never, 'Unknown light')).toThrow('Unknown light: blue');
  });
});
