import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { COMMERCE_SYSTEM_ACTORS } from './actors.js';
import { RETENTION_EXPIRY_ACTOR_ID } from './retention.js';

/**
 * FIX-COM-004 plan D-2, D-5: Commerce's actor constants are entries of the system-actor registry
 * `contracts/schemas/system-actors.json` (ADR-0012 R4, R7), read here as a file because Commerce
 * takes no dependency on `@fixora/platform-events`; the outbox refuses an unregistered id anyway.
 */
const registryPath = fileURLToPath(
  new URL('../../../../../contracts/schemas/system-actors.json', import.meta.url),
);
const registry = JSON.parse(readFileSync(registryPath, 'utf8')) as {
  readonly entries: readonly { key: string; actor_id: string; kind: string; owner: string }[];
};

describe('FIX-COM-004 D-5: the Commerce system actors', () => {
  test('each constant is the registry entry of its key, with its owner and kind', () => {
    const kinds: Record<string, string> = {
      'commerce.provider-answer': 'automation',
      'commerce.reconcile-payments': 'job',
      'commerce.claim-opened': 'consumer',
      'commerce.claim-closed': 'consumer',
      'commerce.provider-webhook': 'automation',
      // G-COM-DEL-1 (reporting half): owned by the domain, as service-execution.erasure-held-report
      'commerce.erasure-held-report': 'consumer',
      // FIX-COM-004 Part 3 (P3-D10): the provider-calling sweep on the payments queue
      'commerce.reconcile-provider-facts': 'job',
      // G-COM-004-1 step 3: the consumer of WORK_ORDER_CANCELLED and the regular check
      'commerce.release-hold': 'job',
    };
    const owners: Record<string, string> = { 'commerce.erasure-held-report': 'commerce' };
    expect(Object.keys(COMMERCE_SYSTEM_ACTORS).sort()).toEqual(Object.keys(kinds).sort());
    for (const [key, id] of Object.entries(COMMERCE_SYSTEM_ACTORS)) {
      const entry = registry.entries.find((e) => e.key === key);
      expect(entry, key).toMatchObject({
        actor_id: id,
        kind: kinds[key],
        owner: owners[key] ?? 'FIX-COM-004',
      });
    }
  });

  test('FIX-COM-004 Part 4: the one actor the key expiry accepts is the registry entry retention-expiry', () => {
    expect(registry.entries.find((e) => e.key === 'retention-expiry')).toMatchObject({
      actor_id: RETENTION_EXPIRY_ACTOR_ID,
      kind: 'job',
      owner: 'FIX-DATA-007',
    });
  });

  test('no other registry entry names a commerce key', () => {
    const commerce = registry.entries
      .filter((e) => e.key.startsWith('commerce.'))
      .map((e) => e.key);
    expect(commerce.sort()).toEqual(Object.keys(COMMERCE_SYSTEM_ACTORS).sort());
  });
});
