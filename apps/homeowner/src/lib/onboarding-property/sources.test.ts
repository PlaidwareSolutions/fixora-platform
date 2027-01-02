import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { OPERATIONS } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

const src = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function* files(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) yield path;
  }
}

describe('AC-13: no module uses the Geolocation API', () => {
  it('has no reference outside the Permissions-Policy header that forbids it', () => {
    const offenders = [...files(src)]
      .filter((path) => !path.endsWith('security-headers.ts'))
      .filter((path) =>
        /geolocation|getCurrentPosition|watchPosition/i.test(readFileSync(path, 'utf8')),
      );
    expect(offenders).toEqual([]);
  });
});

describe('the operations the screens call exist in the contract with the rules they assume', () => {
  const calls = [...files(src)]
    .filter(
      (path) =>
        path.includes('/components/onboarding/') || path.includes('/lib/onboarding-property/'),
    )
    .flatMap((path) => [...readFileSync(path, 'utf8').matchAll(/api\.call\(\s*'([A-Za-z]+)'/g)])
    .map((match) => match[1] ?? '');

  it('finds the calls', () => {
    expect(new Set(calls)).toEqual(
      new Set([
        'getCurrentUserContext',
        'checkServiceability',
        'createProperty',
        'listProperties',
        'getPropertyTwin',
        'addPropertySystem',
        'addEquipment',
        'identifyEquipment',
        'grantConsent',
        'withdrawConsent',
        'joinWaitlist',
        'listMyWaitlistEntries',
        'leaveWaitlist',
        'getEffectiveConsent',
      ]),
    );
  });

  it.each([
    ['createProperty', true, false],
    ['addPropertySystem', true, true],
    ['addEquipment', true, true],
    ['identifyEquipment', true, true],
    ['grantConsent', true, false],
    ['withdrawConsent', true, false],
    ['joinWaitlist', true, false],
    ['leaveWaitlist', true, false],
    ['checkServiceability', false, false],
    ['listProperties', false, false],
    ['getPropertyTwin', false, false],
    ['listMyWaitlistEntries', false, false],
    ['getEffectiveConsent', false, false],
  ] as const)('%s: idempotent %s, versioned %s, bearer auth', (id, idempotent, versioned) => {
    const operation = OPERATIONS[id];
    expect(operation.idempotent).toBe(idempotent);
    expect(operation.versioned).toBe(versioned);
    expect(operation.security).toEqual(['bearerAuth']);
  });

  it('calls no activation operation (D4)', () => {
    expect(calls).not.toContain('activateProperty');
  });
});
