import { randomUUID } from 'node:crypto';

import type { LabelReadingComposition } from '@fixora/domain-diagnosis-ai/application';
import type { Database } from '@fixora/platform-database';

/** What the scripted label readers of the API suites run as. */
export const LABEL_RUNS_AS: LabelReadingComposition['runsAs'] = Object.freeze({
  providerKey: 'label-provider',
  modelKey: 'label-model',
  promptChecksum: 'c'.repeat(64),
});

/**
 * The active label rollout the owner's recorded approval would allow (OD-DIAG-011-01). Nothing in the
 * platform can activate a first rollout yet, so the triggers are off for this one insert.
 */
export async function activateLabelRollout(database: Database): Promise<void> {
  await database.transaction(async (tx) => {
    await tx.query('SET LOCAL session_replication_role = replica');
    await tx.query(
      `WITH model AS (INSERT INTO diagnosis.model_versions (provider_key, model_key, version_label)
                      VALUES ($1, $2, '1') RETURNING id),
            prompt AS (INSERT INTO diagnosis.prompt_versions (prompt_key, version_number, content_checksum)
                       VALUES ('label-prompt', 1, $3) RETURNING id),
            rule AS (INSERT INTO diagnosis.rule_versions (rule_key, version_number, content_checksum)
                     VALUES ('label-rule', 1, $3) RETURNING id)
       INSERT INTO diagnosis.ai_rollouts
         (environment, purpose, kind, model_version_id, prompt_version_id, rule_version_id,
          evidence_reference, status, proposed_by, proposed_at, decided_by, decided_at, version)
       SELECT 'development', 'LABEL_READING', 'ROLLOUT', model.id, prompt.id, rule.id, 'EVAL-SEED',
              'ACTIVE', $4, now() - interval '2 hours', $5, now() - interval '1 hour', 2
         FROM model, prompt, rule`,
      [
        LABEL_RUNS_AS.providerKey,
        LABEL_RUNS_AS.modelKey,
        LABEL_RUNS_AS.promptChecksum,
        randomUUID(),
        randomUUID(),
      ],
    );
  });
}
