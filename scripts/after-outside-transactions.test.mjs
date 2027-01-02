/**
 * G-COM-005-62 (docs/implementation/G-COM-005-62-plan.md, LL-5 and section 3 item 1): a transaction
 * that saves something from outside (a provider's answer or report, a paid result) waits for a lock
 * as long as a job may, also in the API. This list names the files that call outside and open
 * transactions, how many of them come `after` the call with that longer limit, how many are `other`,
 * and what happens when one reaches the limit. In the two places where money moves the list is
 * complete: a file there that opens a transaction and is not listed fails, and so does a changed count.
 * It counts words in the code of a file, not places: a longer limit that moves from one transaction of a
 * file to another leaves both counts as they are. That is for a reviewer and the tests with a held lock.
 * It runs under `pnpm test` through `workspace:test`.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const COMPLETE = ['platform/payments/src', 'domains/commerce/src/application/commands'];
const TEST = /(?:\.test\.ts$|test-support|\/testing(?:\/|\.ts$))/;

const NEXT_RUN = 'Job: rolled back and counted as failed; the next run does it.';
const NO_CALL =
  'Calls nobody outside itself. Rolled back: nothing is written, and it can be asked again.';
const CALL_AGAIN =
  'Before the call: nothing was sent. After it: the answer is saved again or read again by the regular check.';

/** file: [after, other, what happens at the limit] */
const LISTED = {
  'apps/api/src/bootstrap.ts': [
    0,
    1,
    'The command of a manual action: rolled back and asked again with the same key inside the port’s ten seconds; after the last try the action is FAILED, with nothing done.',
  ],
  'apps/api/src/http/pipeline.ts': [
    1,
    1,
    'A provider’s report: nothing is saved and the answer is an error, so the provider sends it again. Any other route: rolled back, a 503 that may be repeated.',
  ],
  'domains/commerce/src/application/commands/advance.ts': [8, 17, CALL_AGAIN],
  'domains/commerce/src/application/commands/capture-check.ts': [1, 1, CALL_AGAIN],
  'domains/commerce/src/application/commands/check-alerts.ts': [0, 1, NO_CALL],
  'domains/commerce/src/application/commands/customer-record.ts': [0, 1, NO_CALL],
  'domains/commerce/src/application/commands/dispute-check.ts': [1, 1, CALL_AGAIN],
  'domains/commerce/src/application/commands/ended-jobs.ts': [0, 9, NEXT_RUN],
  'domains/commerce/src/application/commands/hold-looks.ts': [0, 3, NEXT_RUN],
  'domains/commerce/src/application/commands/payee-account.ts': [0, 1, NO_CALL],
  'domains/commerce/src/application/commands/payee-onboarding.ts': [3, 2, CALL_AGAIN],
  'domains/commerce/src/application/commands/payee-setup-address.ts': [1, 2, CALL_AGAIN],
  'domains/commerce/src/application/commands/payee-status.ts': [1, 8, CALL_AGAIN],
  'domains/commerce/src/application/commands/payment-entry.ts': [3, 6, CALL_AGAIN],
  'domains/commerce/src/application/commands/payout-advance.ts': [5, 12, CALL_AGAIN],
  'domains/commerce/src/application/commands/payout-commands.ts': [0, 1, NO_CALL],
  'domains/commerce/src/application/commands/payout-compare.ts': [0, 4, NEXT_RUN],
  'domains/commerce/src/application/commands/payout-creation.ts': [2, 2, CALL_AGAIN],
  'domains/commerce/src/application/commands/payout-evaluation.ts': [0, 9, NEXT_RUN],
  'domains/commerce/src/application/commands/payout-outcome.ts': [0, 1, NO_CALL],
  'domains/commerce/src/application/commands/payout-stuck.ts': [0, 1, NO_CALL],
  'domains/commerce/src/application/commands/payout-sweep.ts': [0, 5, NEXT_RUN],
  'domains/commerce/src/application/commands/provider-sweep.ts': [0, 12, NEXT_RUN],
  'domains/commerce/src/application/commands/record-recovery.ts': [4, 0, CALL_AGAIN],
  'domains/commerce/src/application/commands/refused-second-person.ts': [
    0,
    1,
    'The audit row about a refusal that already stands: it is not written, that is logged, and the refusal is answered the same.',
  ],
  'domains/commerce/src/application/commands/saved-answers.ts': [0, 3, NEXT_RUN],
  'domains/commerce/src/application/commands/sweep.ts': [0, 4, NEXT_RUN],
  'domains/commerce/src/application/commands/undecided-pay.ts': [0, 2, NEXT_RUN],
  'domains/customer-identity/src/application/commands/privacy-export-preparation.ts': [
    0,
    8,
    'Job, 30 seconds. The request stays open, and the next run prepares the same files again.',
  ],
  'domains/diagnosis-ai/src/application/commands/deletion-operations.ts': [
    0,
    2,
    'Job, 30 seconds. The intent stays, and the next pass deletes again; deleting twice does nothing.',
  ],
  'domains/diagnosis-ai/src/application/queries/read-equipment-label.ts': [
    1,
    2,
    'Before the reading: nothing was paid. After it: the result is saved with the longer limit.',
  ],
  'domains/ecosystem/src/application/commands/delivery-runner.ts': [
    0,
    2,
    'Job, 30 seconds. The delivery stays due and is tried again with its own key.',
  ],
  'domains/engagement/src/application/commands/email-channel.ts': [
    0,
    4,
    'Job, 30 seconds. Before the send: nothing was sent. After it: the run counts a failure, and the attempt is handled as one whose answer was lost.',
  ],
  'domains/operations/src/application/commands/manual-action-commands.ts': [
    1,
    1,
    'Before the call to the owning domain: nothing was done. After it: the finish is saved with the longer limit.',
  ],
  'platform/payments/src/calls.ts': [2, 4, CALL_AGAIN],
  'platform/payments/src/closed-calls.ts': [1, 1, CALL_AGAIN],
  'platform/payments/src/created-records.ts': [3, 2, CALL_AGAIN],
  'platform/payments/src/not-taken.ts': [0, 2, CALL_AGAIN],
  'platform/payments/src/reads.ts': [1, 0, CALL_AGAIN],
  'platform/payments/src/silent-payouts.ts': [2, 3, CALL_AGAIN],
  'platform/payments/src/webhook-facts.ts': [1, 0, CALL_AGAIN],
};

/** Comments out, so that only code is counted. */
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
export function countTransactions(text) {
  const plain = code(text).replace(/import\s[^;]*;/g, '');
  const after = plain.match(/\bAFTER_OUTSIDE\b/g)?.length ?? 0;
  const all = plain.match(/\.transaction\(/g)?.length ?? 0;
  return [after, all - after];
}
const read = (file) => readFileSync(join(root, file), 'utf8');

function* sources(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* sources(full);
    else if (entry.name.endsWith('.ts')) yield relative(root, full).split('\\').join('/');
  }
}

describe('G-COM-005-62: each transaction after a call to the outside is decided', () => {
  for (const [file, [after, other, atLimit]] of Object.entries(LISTED)) {
    test(file, () => {
      assert.deepEqual(countTransactions(read(file)), [after, other], atLimit);
      assert.ok(atLimit.length > 0);
    });
  }

  test('where money moves, no file with a transaction is missing from the list', () => {
    const missing = COMPLETE.flatMap((dir) => [...sources(join(root, dir))]).filter(
      (file) => !TEST.test(file) && !(file in LISTED) && /\.transaction\(/.test(code(read(file))),
    );
    assert.deepEqual(missing, []);
  });

  test('comments and imports are not counted', () => {
    const text = [
      "import { AFTER_OUTSIDE } from 'x';",
      '/** AFTER_OUTSIDE and db.transaction( */',
      'await db.transaction(save, AFTER_OUTSIDE);',
      'await db.transaction(ask); // .transaction(',
    ].join('\n');
    assert.deepEqual(countTransactions(text), [1, 1]);
  });
});
