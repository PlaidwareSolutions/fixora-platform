import test from 'node:test';
import assert from 'node:assert/strict';
import { validateInputs, validateReview } from './review-validation.mjs';

const sha = 'a'.repeat(40);
const id = 'FIX-PLAT-008';
const plan = 'docs/implementation/FIX-PLAT-008-plan.md';
const valid = () => ({
  requirement_id: id,
  phase: 1,
  reviewed_sha: sha,
  recommendation: 'ready_for_human_review',
  summary: 'Advisory review',
  findings: [],
  human_decisions: [],
});

test('validates the pinned plan inputs', () =>
  assert.doesNotThrow(() => validateInputs(id, sha, plan)));
for (const path of [
  '../CLAUDE.md',
  'docs/implementation/../../CLAUDE.md',
  'docs/implementation/../CLAUDE.md',
  'docs/implementation/a b.md',
  'docs/implementation/x\\y.md',
  '/tmp/plan.md',
  'docs/implementation/a:bad.md',
]) {
  test('rejects unsafe plan path: ' + path, () =>
    assert.throws(() => validateInputs(id, sha, path)),
  );
}
test('rejects plan path for another requirement', () => {
  assert.throws(() => validateInputs(id, sha, 'docs/implementation/FIX-PLAT-007-plan.md'));
});
test('rejects invalid requirement and SHA', () => {
  assert.throws(() => validateInputs('FIX-PLAT-8', sha, plan));
  assert.throws(() => validateInputs(id, 'abc', plan));
});
test('accepts exact well-formed review', () =>
  assert.equal(validateReview(valid(), id, sha).phase, 1));
test('rejects mismatch and extra fields', () => {
  assert.throws(() => validateReview({ ...valid(), reviewed_sha: 'b'.repeat(40) }, id, sha));
  assert.throws(() => validateReview({ ...valid(), approved: true }, id, sha));
});
test('rejects malformed findings and decisions', () => {
  assert.throws(() =>
    validateReview(
      { ...valid(), findings: [{ severity: 'major', source: 'plan', issue: 'x' }] },
      id,
      sha,
    ),
  );
  assert.throws(() => validateReview({ ...valid(), human_decisions: [42] }, id, sha));
});
