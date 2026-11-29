import { describe, expect, it } from 'vitest';

import { recordScreensShown } from './release';

describe('FIX-HO-016 D-2: the release refusal of the interim wording', () => {
  it('shows the record screens in development and staging only', () => {
    expect(recordScreensShown('development')).toBe(true);
    expect(recordScreensShown('staging')).toBe(true);
    expect(recordScreensShown('production')).toBe(false);
  });

  it('fails closed for any environment it does not know', () => {
    expect(recordScreensShown('preview' as never)).toBe(false);
  });
});
