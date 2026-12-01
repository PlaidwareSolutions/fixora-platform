import { mintChange } from './changes.js';

/**
 * TEST-ONLY (FIX-GROW-003 decision D-2): mints a hand-made change so the FIX-GROW-001 repository
 * suites can keep probing persistence rules (compare-and-set, the state CHECKs, a missing row) that
 * no legal operation reaches. `sources.test.ts` holds that no production source imports this file
 * or `mintChange`.
 */
export const testChange = <T extends object>(change: T): Readonly<T> => mintChange(change);
