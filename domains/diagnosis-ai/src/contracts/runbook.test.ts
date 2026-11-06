import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

/**
 * FIX-DIAG-005 AC-07: the interim Operations fallback is documented and the gap to specification
 * section 25 item 11 is stated. A test, because an unread document is not a requirement met.
 */
const read = (path: string): string =>
  readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8');

describe('the Diagnosis review runbook', () => {
  const runbook = read('docs/runbooks/diagnosis-review.md');

  test('it states the gap to specification section 25 item 11 and the decision that sets the interim', () => {
    expect(runbook).toMatch(/section 25 item 11/);
    expect(runbook).toMatch(/Operations domain is Wave 8/);
    expect(runbook).toMatch(/OD-W2-05/);
  });

  test('it says plainly what does not work today and what a stranded review means', () => {
    expect(runbook).toMatch(/does not work today/);
    expect(runbook).toMatch(/stranded/);
  });

  test('FIX-DIAG-007: it says how a held case is found, that the orchestrator is not switched on, and what a reviewer may write for a case with no active policy', () => {
    expect(runbook).toMatch(/GET \/api\/v1\/manage\/diagnostics\/held/);
    expect(runbook).toMatch(/not switched on in any environment/);
    expect(runbook).toMatch(/conclude-with-result/);
    expect(runbook).toMatch(/no price, range or estimate figure/);
    expect(runbook).toMatch(/does not clear the check/);
    // the refusals stay in the document: a deny is only a safety close
    expect(runbook).toMatch(/real `deny`/);
  });

  test('it is listed in the runbook index and invents no guidance wording', () => {
    expect(read('docs/runbooks/README.md')).toMatch(/diagnosis-review\.md/);
    expect(runbook).not.toMatch(/gas|smoke|carbon monoxide|evacuate|call 911/i);
  });
});
