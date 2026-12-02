import { createHash } from 'node:crypto';

import type { ActiveAiRollout } from '@fixora/domain-diagnosis-ai/application';

import type { AnalysisVersionSource, AnalysisVersions } from '../ports.js';

/**
 * The versions the real adapter runs as, read from the active AI rollout record (FIX-DIAG-011 plan
 * D-17; founder round 27, OD-W9-17). Read just before each send, never cached. It answers
 * `undefined`, so the orchestrator sends nothing and a person reviews the case, when:
 *
 * - no rollout is active in this environment;
 * - the active model version is not the provider and model this adapter actually runs (the record
 *   would otherwise claim a model nobody called; ADR-0016 names one, a switch is a reviewed change of
 *   the adapter and the owner's approval, OD-DIAG-011-01);
 * - the active prompt version's checksum is not the SHA-256 of the prompt this adapter sends (the
 *   record would otherwise claim a prompt nobody sent).
 *
 * A failed read rejects; the orchestrator treats it the same way (fail closed). The rule version is
 * not compared: the deterministic safety rules are evaluated by Trust & Risk before analysis and
 * no rule content lives in this adapter (Constitution section 11 is unchanged by any rollout).
 */
export interface RolloutExpectation {
  readonly providerKey: string;
  readonly modelKey: string;
  readonly prompt: string;
}

export const sha256Hex = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex');

export function createActiveRolloutSource(options: {
  readonly read: () => Promise<ActiveAiRollout | null>;
  readonly expected: RolloutExpectation;
}): AnalysisVersionSource {
  const promptChecksum = sha256Hex(options.expected.prompt);
  return Object.freeze({
    async read(): Promise<AnalysisVersions | undefined> {
      const active = await options.read();
      if (active === null) return undefined;
      if (
        active.model.provider_key !== options.expected.providerKey ||
        active.model.model_key !== options.expected.modelKey ||
        active.prompt.content_checksum !== promptChecksum
      ) {
        return undefined;
      }
      return Object.freeze({
        modelVersionId: active.model.model_version_id,
        promptVersionId: active.prompt.prompt_version_id,
        ruleVersionId: active.rule.rule_version_id,
      });
    },
  });
}
