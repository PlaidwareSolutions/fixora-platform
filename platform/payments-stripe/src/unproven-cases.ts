import list from './unproven-cases.json' with { type: 'json' };

/** One case of the shared port suite that no run in Stripe's test mode has reached. */
export interface UnprovenCase {
  /** The name of the case in the port suite: `method: OUTCOME`. */
  readonly case: string;
  /** The register entry that says why, and what would close it. */
  readonly gap: string;
}

/** A list as constants. Its type is stated: an emptied file has no entry left to take one from. */
export const unprovenCases = (from: {
  readonly cases: readonly UnprovenCase[];
}): readonly UnprovenCase[] => Object.freeze(from.cases.map((one) => Object.freeze({ ...one })));

/**
 * The cases of the port suite that were never reached in Stripe's test mode (FIX-COM-006 box 4). While
 * one is listed, no live key is taken and the live environment may select no provider
 * (`config.ts`, `environments.ts`); the release gate check and the deployment rules read the same file.
 *
 * What the list does not say: it is written by hand from the runs, and `unproven-cases.test.ts` compares
 * it with the suite and with what the run itself calls out of reach, against a stand-in, not Stripe. A
 * case that is not listed may have been shown with an answer changed or a connection cut on our side
 * (`test-support/test-mode-host.ts`). An empty list therefore opens nothing by itself: every other lock
 * stays.
 */
export const UNPROVEN_PAYMENT_CASES = unprovenCases(list);
