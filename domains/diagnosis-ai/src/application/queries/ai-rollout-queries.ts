import type { Database } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { DIAGNOSIS_AI_VERSION_NOT_FOUND } from '../../domain/errors/diagnosis-errors.js';
import type { AiPurpose, AiRolloutEnvironment } from '../../domain/value-objects/ai-rollout.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import { readPurpose, requireEnvironment } from '../commands/ai-rollout-commands.js';
import { type DiagnosisRuntime, assertAiWorker, requestInvalid } from '../commands/runtime.js';
import {
  type AiRolloutResponse,
  type ModelVersionResponse,
  type PromptVersionResponse,
  type RuleVersionResponse,
  toModelVersionResponse,
  toPromptVersionResponse,
  toRolloutResponse,
  toRuleVersionResponse,
} from './ai-rollout-dto.js';

/**
 * The reads of the AI rollout record (FIX-DIAG-011 plan D-15, D-16). The staff reads (`ai-rollout.read`,
 * platform_admin only) answer this process's environment only and hold ids, codes, an opaque
 * reference and instants, so they write no audit row. `GetActiveAiRollout` is the AI worker's read
 * (the registered `diagnosis.ai-worker` actor only): the active set with the records it names, or
 * `null` when none is active; the worker sends nothing without one (plan D-17).
 */

/** The largest page of the rollout list (the keyset pattern of the staff reads). */
export const MAX_ROLLOUT_PAGE = 50;
/** The newest records of each kind the version list returns. */
export const VERSION_LIST_LIMIT = 100;

export interface ListAiRolloutsInput {
  /** `diagnosis` (when absent) or `label_reading`. */
  readonly purpose?: string | null;
  readonly limit?: string | null;
  readonly after?: string | null;
}

export interface AiRolloutListResponse {
  readonly environment: AiRolloutEnvironment;
  readonly purpose: AiPurpose;
  readonly active: AiRolloutResponse | null;
  readonly rollouts: readonly AiRolloutResponse[];
  readonly next_after: string | null;
}

function readLimit(value: string | null | undefined): number {
  if (value === null || value === undefined) return MAX_ROLLOUT_PAGE;
  if (!/^[1-9][0-9]{0,2}$/.test(value)) throw requestInvalid(['limit']);
  const limit = Number(value);
  if (limit > MAX_ROLLOUT_PAGE) throw requestInvalid(['limit']);
  return limit;
}

export async function listAiRollouts(
  runtime: DiagnosisRuntime,
  database: Database,
  input: ListAiRolloutsInput = {},
): Promise<AiRolloutListResponse> {
  const environment = requireEnvironment(runtime, 'ListAiRollouts');
  const purpose = readPurpose(input.purpose ?? undefined);
  const limit = readLimit(input.limit);
  const after = input.after ?? undefined;
  if (after !== undefined && !isUuid(after)) throw requestInvalid(['after']);
  return database.transaction(async (tx) => {
    const active = await runtime.rollouts.getActive(tx, environment, purpose);
    const page = await runtime.rollouts.list(tx, {
      environment,
      purpose,
      limit: limit + 1,
      ...(after === undefined ? {} : { after }),
    });
    const rows = page.slice(0, limit);
    return Object.freeze({
      environment,
      purpose,
      active: active === undefined ? null : toRolloutResponse(active),
      rollouts: Object.freeze(rows.map(toRolloutResponse)),
      next_after: page.length > limit ? (rows.at(-1)?.id ?? null) : null,
    });
  });
}

export interface AiVersionListResponse {
  readonly models: readonly ModelVersionResponse[];
  readonly prompts: readonly PromptVersionResponse[];
  readonly rules: readonly RuleVersionResponse[];
}

export async function listAiVersions(
  runtime: DiagnosisRuntime,
  database: Database,
): Promise<AiVersionListResponse> {
  return database.transaction(async (tx) => {
    const listed = await runtime.registrations.listVersions(tx, VERSION_LIST_LIMIT);
    return Object.freeze({
      models: Object.freeze(listed.models.map(toModelVersionResponse)),
      prompts: Object.freeze(listed.prompts.map(toPromptVersionResponse)),
      rules: Object.freeze(listed.rules.map(toRuleVersionResponse)),
    });
  });
}

export interface ActiveAiRolloutInput {
  readonly actor: unknown;
}

/** What the AI worker runs as: the active rollout and the three records it names. */
export interface ActiveAiRollout {
  readonly ai_rollout_id: string;
  readonly environment: AiRolloutEnvironment;
  readonly model: ModelVersionResponse;
  readonly prompt: PromptVersionResponse;
  readonly rule: RuleVersionResponse;
}

export async function getActiveAiRollout(
  runtime: DiagnosisRuntime,
  database: Database,
  input: ActiveAiRolloutInput,
): Promise<ActiveAiRollout | null> {
  assertAiWorker(runtime, 'GetActiveAiRollout', input.actor);
  const environment = requireEnvironment(runtime, 'GetActiveAiRollout');
  return database.transaction(async (tx) => {
    const active = await runtime.rollouts.getActive(tx, environment, 'DIAGNOSIS');
    if (active === undefined) return null;
    const [model, prompt, rule] = [
      await runtime.versions.getModelVersion(tx, active.modelVersionId),
      await runtime.versions.getPromptVersion(tx, active.promptVersionId),
      await runtime.versions.getRuleVersion(tx, active.ruleVersionId),
    ];
    // the foreign keys make this unreachable; an unreadable set is never guessed
    if (model === undefined || prompt === undefined || rule === undefined) {
      throw new AppError(DIAGNOSIS_AI_VERSION_NOT_FOUND);
    }
    return Object.freeze({
      ai_rollout_id: active.id,
      environment,
      model: toModelVersionResponse(model),
      prompt: toPromptVersionResponse(prompt),
      rule: toRuleVersionResponse(rule),
    });
  });
}
