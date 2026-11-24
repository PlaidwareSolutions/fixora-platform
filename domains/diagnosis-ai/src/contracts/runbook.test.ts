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

  test('FIX-DIAG-007: it says how a held case is found and what a reviewer may write for a case with no active policy', () => {
    expect(runbook).toMatch(/GET \/api\/v1\/manage\/diagnostics\/held/);
    expect(runbook).toMatch(/conclude-with-result/);
    expect(runbook).toMatch(/no price, range or estimate figure/);
    expect(runbook).toMatch(/does not clear the check/);
    // the refusals stay in the document: a deny is only a safety close
    expect(runbook).toMatch(/real `deny`/);
  });

  test('FIX-DIAG-009: where processing is switched on the worker routes a held case by itself, with no AI provider; where it is off, the step does not work', () => {
    expect(runbook).toMatch(/DIAGNOSIS_PROCESSING=on/);
    expect(runbook).toMatch(/routes a held case to review by itself, with no staff call/);
    expect(runbook).toMatch(/No AI provider runs there/);
    expect(runbook).toMatch(/never Production/);
    expect(runbook).toMatch(/Where processing is not switched on in an environment/);
    expect(runbook).toMatch(/ai-media:RunOrchestrator/);
    expect(runbook).toMatch(/AI_ORCHESTRATOR_NO_PROVIDER/);
    expect(runbook).not.toMatch(/with the failure reason `PROVIDER_ERROR` and nothing sent/);
  });

  test('FIX-DIAG-009: the slice runbook says the events wait in ai-media until the switch, seal then apply, and that an old case never moves', () => {
    const slice = read('docs/runbooks/diagnosis-slice.md');
    expect(slice).toMatch(/routed to `ai-media`/);
    expect(slice).toMatch(/DIAGNOSIS_PROCESSING/);
    expect(slice).toMatch(/sealed the two R2 credentials of the AI worker's own token/);
    expect(slice).toMatch(/Activation record: diagnosis case processing/);
    expect(slice).toMatch(/per bucket, not per prefix/);
    expect(slice).toMatch(/\/proc\/<ppid>\/environ/);
    expect(slice).toMatch(/Not enforced by the operating system/);
    expect(slice).toMatch(/no staff `route-to-review` call is needed/);
    expect(slice).toMatch(/never move: use a new case/);
    expect(slice).not.toMatch(/`EVENT_QUEUE_ROUTES` is empty/);
  });

  test('it is listed in the runbook index and invents no guidance wording', () => {
    expect(read('docs/runbooks/README.md')).toMatch(/diagnosis-review\.md/);
    expect(runbook).not.toMatch(/gas|smoke|carbon monoxide|evacuate|call 911/i);
  });
});
