import type { Transaction } from '@fixora/platform-database';

import type {
  ModelVersion,
  PromptVersion,
  RuleVersion,
  VersionRecordRepository,
} from '../../domain/aggregates/model.js';

/**
 * The reviewed version seed (requirement step 9; FIX-DIAG-002 decision D-22). Since FIX-DIAG-011
 * (closing amendment A-2) the staff commands `Register{Model,Prompt,Rule}Version`
 * (`ai-rollout-commands.ts`) create versions, audited and idempotent on the same unique keys; this
 * seed stays for a test or a deployment step and writes no audit row. The list shipped in
 * `REVIEWED_VERSIONS` is empty: every real entry needs the AI vendor (OD-W2-01) or the safety rules
 * (OD-W2-04), neither of which is decided.
 */
export interface ReviewedVersions {
  readonly models: readonly Pick<ModelVersion, 'providerKey' | 'modelKey' | 'versionLabel'>[];
  readonly prompts: readonly Pick<
    PromptVersion,
    'promptKey' | 'versionNumber' | 'contentChecksum'
  >[];
  readonly rules: readonly Pick<RuleVersion, 'ruleKey' | 'versionNumber' | 'contentChecksum'>[];
}

export const REVIEWED_VERSIONS: ReviewedVersions = Object.freeze({
  models: Object.freeze([]),
  prompts: Object.freeze([]),
  rules: Object.freeze([]),
});

export async function registerReviewedVersions(
  repository: VersionRecordRepository,
  tx: Transaction,
  list: ReviewedVersions = REVIEWED_VERSIONS,
): Promise<{ models: number; prompts: number; rules: number }> {
  for (const model of list.models) await repository.registerModelVersion(tx, model);
  for (const prompt of list.prompts) await repository.registerPromptVersion(tx, prompt);
  for (const rule of list.rules) await repository.registerRuleVersion(tx, rule);
  return { models: list.models.length, prompts: list.prompts.length, rules: list.rules.length };
}
