/**
 * The payment cases never reached in the provider's test mode (FIX-COM-006 box 4), read from the one
 * list the payment adapter ships. The release gate check and the deployment rules both read it here.
 * Read only and dependency-free. A list that is missing or not sound throws: it is never "none left".
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const UNPROVEN_CASES_PATH = 'platform/payments-stripe/src/unproven-cases.json';

const CASE = /^[a-z][A-Za-z]*: [A-Z][A-Z_]*$/;
const GAP = /^G-[A-Z0-9]+(?:-[A-Z0-9]+)+$/;

/** The names of the listed cases. Its messages quote nothing of the file. */
export function unprovenCaseNames(list) {
  if (!Array.isArray(list?.cases)) throw new Error('needs a list called cases');
  const names = list.cases.map((one, index) => {
    if (!CASE.test(one?.case ?? '') || !GAP.test(one?.gap ?? '')) {
      throw new Error(`entry ${String(index + 1)} needs a case and a gap`);
    }
    return one.case;
  });
  if (new Set(names).size !== names.length) throw new Error('names a case twice');
  return names;
}

export const readUnprovenCaseNames = (root) =>
  unprovenCaseNames(JSON.parse(readFileSync(join(root, UNPROVEN_CASES_PATH), 'utf8')));
