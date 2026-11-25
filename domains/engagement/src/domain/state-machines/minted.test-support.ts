import { mintChange } from './changes.js';

/**
 * TEST-ONLY (FIX-ENG-003 decision D-2): mints a hand-made change so the FIX-ENG-001 repository
 * suites can keep probing persistence rules (compare-and-set, the schema's CHECKs and guards) that
 * no legal operation reaches, such as a submission while the schema guard is dropped.
 * `sources.test.ts` holds that no production source imports this file or `mintChange`.
 */
export const testChange = <T extends object>(change: T): Readonly<T> => mintChange(change);
