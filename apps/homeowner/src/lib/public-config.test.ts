import { loadPublicConfig } from '@fixora/platform-config/public';
import { describe, expect, it } from 'vitest';

import { homeownerPublicSection } from './public-config';

const load = (more: Record<string, string>) =>
  loadPublicConfig({
    source: {
      PUBLIC_APP_ENV: 'development',
      PUBLIC_API_BASE_URL: 'http://127.0.0.1:4310',
      PUBLIC_AUTH_PROVIDER: 'none',
      ...more,
    },
    sections: [homeownerPublicSection],
  }).config.homeowner.PUBLIC_LABEL_PHOTO;

describe('homeownerPublicSection', () => {
  it('keeps the label photo off when nobody sets it, and takes only off and on (FIX-HO-023)', () => {
    expect(load({})).toBe('off');
    expect(load({ PUBLIC_LABEL_PHOTO: 'on' })).toBe('on');
    expect(() => load({ PUBLIC_LABEL_PHOTO: 'yes' })).toThrow(/PUBLIC_LABEL_PHOTO/);
  });
});
