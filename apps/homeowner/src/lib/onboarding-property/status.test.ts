import { describe, expect, it } from 'vitest';

import { statusLabel } from './status';

describe('statusLabel', () => {
  it('speaks plainly and never shows the raw token', () => {
    expect(statusLabel('DRAFT')).toBe('Saved as a draft');
    expect(statusLabel('ACTIVE')).toBe('Active');
    expect(statusLabel('ARCHIVED')).toBe('Archived');
    expect(statusLabel('SOMETHING_NEW')).toBe('Other');
  });
});
