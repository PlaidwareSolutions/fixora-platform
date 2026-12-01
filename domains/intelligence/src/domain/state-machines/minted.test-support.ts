import { mintChange } from './changes.js';

/**
 * TEST-ONLY (FIX-INT-003 decision D-2): mints a hand-made change so the FIX-INT-001 repository
 * suites can keep probing persistence rules (compare-and-set, the state CHECKs, the OD-W9-11 gate,
 * a missing row) that no legal operation reaches. `sources.test.ts` holds that no production source
 * imports this file or `mintChange`.
 */
export const testChange = <T extends object>(change: T): Readonly<T> => mintChange(change);
