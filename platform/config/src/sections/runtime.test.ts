import { describe, expect, test } from 'vitest';

import { publicRuntimeSection } from './public-runtime.js';
import { runtimeSection } from './runtime.js';

describe('runtime sections', () => {
  test('the server runtime section declares the four required identity keys, none with a default', () => {
    expect(runtimeSection.kind).toBe('server');
    expect(runtimeSection.name).toBe('runtime');
    expect(
      Object.entries(runtimeSection.fields).map(([key, declared]) => [
        key,
        declared.spec.kind,
        declared.spec.presence,
        declared.spec.secret,
        declared.spec.expected,
        declared.spec.owner,
      ]),
    ).toEqual([
      [
        'APP_ENV',
        'enum',
        'required',
        false,
        'one of development, staging, production',
        'FIX-PLAT-001',
      ],
      [
        'NODE_ENV',
        'enum',
        'required',
        false,
        'one of development, test, production',
        'FIX-PLAT-001',
      ],
      ['SERVICE_NAME', 'string', 'required', false, 'non-empty text', 'FIX-PLAT-001'],
      ['SERVICE_VERSION', 'string', 'required', false, 'non-empty text', 'FIX-PLAT-001'],
    ]);
  });

  test('the public runtime section declares only the public environment label', () => {
    expect(publicRuntimeSection.kind).toBe('public');
    expect(publicRuntimeSection.name).toBe('runtime');
    expect(Object.keys(publicRuntimeSection.fields)).toEqual(['PUBLIC_APP_ENV']);
    const declared = publicRuntimeSection.fields.PUBLIC_APP_ENV.spec;
    expect([declared.kind, declared.presence, declared.secret, declared.expected]).toEqual([
      'enum',
      'required',
      false,
      'one of development, staging, production',
    ]);
  });
});
