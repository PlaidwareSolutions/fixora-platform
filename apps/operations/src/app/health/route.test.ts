import { describe, expect, it } from 'vitest';

import { GET } from './route';

describe('GET /health (AC-09)', () => {
  it('answers ok with no configuration and no session, and is never cached', async () => {
    const response = GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});
