import { loadServerConfig } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import { isServiceIdentity, serviceIdentityFrom } from './identity.js';

describe('serviceIdentityFrom (S-4)', () => {
  test('maps the runtime section of the real configuration contract, frozen, without NODE_ENV', () => {
    const { config } = loadServerConfig({
      source: {
        APP_ENV: 'staging',
        NODE_ENV: 'production',
        SERVICE_NAME: 'fixora-api',
        SERVICE_VERSION: 'build-123',
      },
    });
    const identity = serviceIdentityFrom(config.runtime);
    expect(identity).toEqual({
      service_name: 'fixora-api',
      service_version: 'build-123',
      environment: 'staging',
    });
    expect(Object.keys(identity)).toEqual(['service_name', 'service_version', 'environment']);
    expect(Object.isFrozen(identity)).toBe(true);
    expect(JSON.stringify(identity)).not.toContain('NODE_ENV');
  });

  test('isServiceIdentity guards a JavaScript caller', () => {
    expect(
      isServiceIdentity({ service_name: 'a', service_version: 'b', environment: 'development' }),
    ).toBe(true);
    for (const value of [
      undefined,
      null,
      'fixora-api',
      { service_name: '', service_version: 'b', environment: 'development' },
      { service_name: 'a', service_version: ' ', environment: 'development' },
      { service_name: 'a', service_version: 'b', environment: 'prod' },
      { service_name: 'a', service_version: 'b' },
    ]) {
      expect(isServiceIdentity(value)).toBe(false);
    }
  });
});
