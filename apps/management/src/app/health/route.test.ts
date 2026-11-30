import { afterEach, describe, expect, it, vi } from 'vitest';

import { GET } from './route';

const RUNTIME = {
  APP_ENV: 'development',
  SERVICE_NAME: 'management-web',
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
    vi.stubEnv('PUBLIC_AUTH_PROVIDER', 'stytch'); // a provider without its API origin and application origin
    const response = GET();
    expect(response.status).toBe(503);
    const text = JSON.stringify(await response.json());
    expect(text).toBe('{"status":"misconfigured"}');
  });

  it('answers 503 when the provider lacks its server keys, naming neither key nor value (FIX-SEC-005 Part 2)', async () => {
    for (const [key, value] of Object.entries(RUNTIME)) vi.stubEnv(key, value);
    vi.stubEnv('PUBLIC_AUTH_PROVIDER', 'stytch');
    vi.stubEnv('PUBLIC_API_BASE_URL', 'http://127.0.0.1:5611');
    vi.stubEnv('STAFF_APP_ORIGIN', 'http://127.0.0.1:5610');
    vi.stubEnv('STYTCH_PROJECT_ID', 'fixture-project-0000');
    vi.stubEnv('STYTCH_ENV', 'test'); // no STYTCH_SECRET
    const response = GET();
    expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).toBe('{"status":"misconfigured"}');
    vi.stubEnv('STYTCH_SECRET', 'fixture-stytch-secret-0000');
    expect(GET().status).toBe(200);
  });

  it('answers 503 when the runtime keys are missing', () => {
    for (const key of Object.keys(RUNTIME)) vi.stubEnv(key, '');
    expect(GET().status).toBe(503);
  });
});
