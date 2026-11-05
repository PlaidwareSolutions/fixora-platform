import { afterEach, describe, expect, it, vi } from 'vitest';

import { GET } from './route';

const RUNTIME = {
  APP_ENV: 'development',
  SERVICE_NAME: 'operations-web',
  SERVICE_VERSION: 'test',
  PUBLIC_APP_ENV: 'development',
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('GET /health (AC-09)', () => {
  it('answers ok with the runtime keys only and no sign-in configuration, never cached', async () => {
    for (const [key, value] of Object.entries(RUNTIME)) vi.stubEnv(key, value);
    const response = GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('answers 503 when the configuration is wrong, as the pages would, without naming the key', async () => {
    for (const [key, value] of Object.entries(RUNTIME)) vi.stubEnv(key, value);
    vi.stubEnv('PUBLIC_AUTH_PROVIDER', 'stytch'); // a provider without its API origin and token
    const response = GET();
    expect(response.status).toBe(503);
    const text = JSON.stringify(await response.json());
    expect(text).toBe('{"status":"misconfigured"}');
  });

  it('answers 503 when the runtime keys are missing', () => {
    for (const key of Object.keys(RUNTIME)) vi.stubEnv(key, '');
    expect(GET().status).toBe(503);
  });
});
