import { mintChange } from './changes.js';

/**
 * TEST-ONLY (FIX-COM-003 decision D-21): mints a hand-made change so the FIX-COM-001 repository
 * suites can keep probing persistence rules (compare-and-set, the provider reference written once,
 * the schema's CHECKs) that no legal operation reaches. `sources.test.ts` holds that no production
 * source names this file or `mintChange`.
 */
export const testChange = <T extends object>(change: T): Readonly<T> => mintChange(change);
