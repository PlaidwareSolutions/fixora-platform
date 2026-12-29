import { describe, expect, it } from 'vitest';

import { codeRefusalOf, withoutCodeRefusal } from './use-second-factor';

/** Which refusals are about the missing code: the effect `second_factor`, and no other. */
const refusal = (effect: string) => ({ effect, reference: `ref-${effect}` });
const OTHERS = ['retry', 'keep', 'refetch', 'step_up'].map(refusal);
const CODE = refusal('second_factor');

describe('the missing second factor of a screen', () => {
  it('no other refusal of a read replaces the screen', () => {
    for (const other of OTHERS) {
      expect(codeRefusalOf(undefined, [undefined, other]), other.effect).toBeUndefined();
    }
    expect(codeRefusalOf(undefined, [...OTHERS, undefined, CODE])).toBe(CODE);
  });

  it('the refusal of a command comes before that of a read', () => {
    expect(codeRefusalOf({ reference: 'command' }, [CODE])).toEqual({ reference: 'command' });
  });

  it('the code ends what is said about the code, and nothing else', () => {
    expect(withoutCodeRefusal(CODE)).toBeUndefined();
    expect(withoutCodeRefusal(undefined)).toBeUndefined();
    for (const other of OTHERS) expect(withoutCodeRefusal(other), other.effect).toBe(other);
  });
});
