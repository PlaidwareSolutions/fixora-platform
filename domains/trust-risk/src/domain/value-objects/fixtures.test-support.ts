import { SYSTEM_ACTORS, type SystemActorRegistry } from '@fixora/platform-events';

/**
 * Shared fixtures of the domain unit tests. The v1 system-actor registry holds only `anonymous`, so
 * tests that need a registered `system` actor pass `TEST_REGISTRY` (FIX-RISK-001 decision D10).
 */

export const USER_ID = '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e';
export const SYSTEM_ID = '5e2a7c1d-9b3f-4d8e-a6c0-1f4b8d2e7a39';
export const ANONYMOUS_ID = SYSTEM_ACTORS.entries[0]?.actor_id ?? '';
export const MARKET_ID = '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
export const REGION_ID = '8b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e';
export const DEFINITION_ID = '1c9f3d4e-6e2b-4a7c-8d8e-3f5b7c9d1e2f';
export const VERSION_ID = '2d0a4e5f-7f3c-4b8d-9e9f-4a6c8d0e2f3a';
export const OPERATION_ID = '3e1b5f6a-8a4d-4c9e-8f0a-5b7d9e1f3a4b';

export const TEST_REGISTRY: SystemActorRegistry = Object.freeze({
  version: 2,
  entries: Object.freeze([
    ...SYSTEM_ACTORS.entries,
    Object.freeze({
      key: 'test.trust-risk-job',
      actor_id: SYSTEM_ID,
      kind: 'job' as const,
      owner: 'FIX-RISK-001',
      since: 2,
      description: 'A system actor that exists only in the FIX-RISK-001 unit tests.',
    }),
  ]),
});

export const USER = Object.freeze({ type: 'user' as const, id: USER_ID });
export const SYSTEM = Object.freeze({ type: 'system' as const, id: SYSTEM_ID });
