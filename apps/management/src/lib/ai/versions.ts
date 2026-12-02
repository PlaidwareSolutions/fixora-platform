import type {
  AiRolloutResponse,
  AiVersionListResponse,
  ModelVersionResponse,
  PromptVersionResponse,
  RuleVersionResponse,
} from '@fixora/api-client';

/**
 * The rules of the AI versions screen (FIX-MGMT-007 plan D-4 to D-10), as pure functions. Everything
 * here is presentation: the server (FIX-DIAG-011) decides every proposal and every decision again.
 * One version set (model, prompt, rule) is live per environment. A prompt or a rule change is
 * proposed and a second person approves it; a model version switch and a provider change are
 * refused by the server (OD-DIAG-011-01, ADR-0016), so the screen never offers either.
 */

export const AI_ROLLOUT_PROPOSE_PERMISSION = 'ai-rollout.propose';
export const AI_ROLLOUT_DECIDE_PERMISSION = 'ai-rollout.decide';
export const AI_VERSION_REGISTER_PERMISSION = 'ai-version.register';

export const MAX_REASON_LENGTH = 1000;
/** The server's patterns (the contract's request schemas), so a field is checked before it is sent. */
const EVIDENCE = /^[A-Za-z0-9][A-Za-z0-9._:/#-]{0,199}$/;
const CONTENT_KEY = /^[a-z][a-z0-9._-]{0,63}$/;
const MODEL_KEY = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const VERSION_LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CHECKSUM = /^[0-9a-f]{64}$/;
const WHOLE = /^[1-9][0-9]{0,8}$/;
/** The server's rule: no control character of any kind (`\p{Cc}`). */
const CONTROL = /\p{Cc}/u;

export type VersionKind = 'model' | 'prompt' | 'rule';
export const VERSION_KINDS: readonly VersionKind[] = ['model', 'prompt', 'rule'];
export const KIND_LABEL: Readonly<Record<VersionKind, string>> = Object.freeze({
  model: 'Model',
  prompt: 'Prompt',
  rule: 'Safety and decision rules',
});

/** The three version ids a rollout runs as. */
export type VersionSet = Pick<
  AiRolloutResponse,
  'model_version_id' | 'prompt_version_id' | 'rule_version_id'
>;

/** A short form of an identifier for display; the full one stays in its title. */
export const shortId = (id: string): string => id.slice(0, 8);
const shortSum = (checksum: string): string => checksum.slice(0, 12);

export const modelLabel = (v: ModelVersionResponse): string =>
  `${v.provider_key} / ${v.model_key}, label ${v.version_label}`;
export const contentLabel = (
  key: string,
  v: Pick<PromptVersionResponse, 'version_number' | 'content_checksum'>,
): string =>
  `${key} version ${String(v.version_number)} (checksum ${shortSum(v.content_checksum)}…)`;
export const promptLabel = (v: PromptVersionResponse): string => contentLabel(v.prompt_key, v);
export const ruleLabel = (v: RuleVersionResponse): string => contentLabel(v.rule_key, v);

/** A version the list read does not hold: only the 100 newest of each kind are answered. */
const unlisted = (id: string): string =>
  `version ${shortId(id)}… (not among the 100 newest registered, so only its id is known)`;

export interface NamedSet {
  readonly model: string;
  readonly prompt: string;
  readonly rule: string;
  /** The provider of the set's model, when the model is among the versions read. */
  readonly provider: string | undefined;
}

/** A version set in the words the screen shows, from the registered versions read (D-4). */
export function nameSet(set: VersionSet, versions: AiVersionListResponse): NamedSet {
  const model = versions.models.find((v) => v.model_version_id === set.model_version_id);
  const prompt = versions.prompts.find((v) => v.prompt_version_id === set.prompt_version_id);
  const rule = versions.rules.find((v) => v.rule_version_id === set.rule_version_id);
  return {
    model: model === undefined ? unlisted(set.model_version_id) : modelLabel(model),
    prompt: prompt === undefined ? unlisted(set.prompt_version_id) : promptLabel(prompt),
    rule: rule === undefined ? unlisted(set.rule_version_id) : ruleLabel(rule),
    provider: model?.provider_key,
  };
}

/** Which of the three a set changes against the active one. */
export interface SetChange {
  readonly model: boolean;
  readonly prompt: boolean;
  readonly rule: boolean;
}
export function changeOf(active: VersionSet, next: VersionSet): SetChange {
  return {
    model: active.model_version_id !== next.model_version_id,
    prompt: active.prompt_version_id !== next.prompt_version_id,
    rule: active.rule_version_id !== next.rule_version_id,
  };
}

/** What a set changes and keeps, one line per kind, as the statement before "Confirm" lists it. */
export function changeLines(
  active: VersionSet,
  next: VersionSet,
  versions: AiVersionListResponse,
): readonly { readonly kind: VersionKind; readonly changes: boolean; readonly text: string }[] {
  const change = changeOf(active, next);
  const from = nameSet(active, versions);
  const to = nameSet(next, versions);
  return VERSION_KINDS.map((kind) => ({
    kind,
    changes: change[kind],
    text: change[kind]
      ? `${KIND_LABEL[kind]} changes: from ${from[kind]} to ${to[kind]}.`
      : `${KIND_LABEL[kind]} stays: ${from[kind]}.`,
  }));
}

export function reasonProblem(reason: string): string | undefined {
  if (reason.trim() === '') return 'Give a reason.';
  if (reason.length > MAX_REASON_LENGTH) return `At most ${String(MAX_REASON_LENGTH)} characters.`;
  if (CONTROL.test(reason)) return 'One line, with no control characters.';
  return undefined;
}

export function evidenceProblem(reference: string): string | undefined {
  if (reference === '') return 'Give the reference of the evaluation evidence.';
  if (!EVIDENCE.test(reference)) {
    return 'A document or ticket reference: letters, digits and . _ : / # - only, starting with a letter or digit, no spaces, at most 200 characters.';
  }
  return undefined;
}

/**
 * Why a rollout of this prompt and rule cannot be proposed (D-5): the screen sends only a change of
 * the prompt, the rule or both, with the model the active set runs.
 */
export function rolloutProblem(
  active: VersionSet,
  chosen: { readonly promptVersionId: string; readonly ruleVersionId: string },
  versions: AiVersionListResponse,
): string | undefined {
  // what runs now stays a valid choice even when it is not among the 100 newest read (review M-1)
  if (
    chosen.promptVersionId !== active.prompt_version_id &&
    !versions.prompts.some((v) => v.prompt_version_id === chosen.promptVersionId)
  ) {
    return 'Choose a registered prompt version.';
  }
  if (
    chosen.ruleVersionId !== active.rule_version_id &&
    !versions.rules.some((v) => v.rule_version_id === chosen.ruleVersionId)
  ) {
    return 'Choose a registered rule version.';
  }
  if (
    chosen.promptVersionId === active.prompt_version_id &&
    chosen.ruleVersionId === active.rule_version_id
  ) {
    return 'These are the versions running now: choose another prompt or rule version to propose a change.';
  }
  return undefined;
}

/** The rollout the screen proposes: the chosen prompt and rule with the model that runs now. */
export const proposedSet = (
  active: VersionSet,
  chosen: { readonly promptVersionId: string; readonly ruleVersionId: string },
): VersionSet => ({
  model_version_id: active.model_version_id,
  prompt_version_id: chosen.promptVersionId,
  rule_version_id: chosen.ruleVersionId,
});

/** The proposal waiting for a second person, if any (the server allows one per environment). */
export const pendingOf = (rollouts: readonly AiRolloutResponse[]): AiRolloutResponse | undefined =>
  rollouts.find((rollout) => rollout.status === 'PROPOSED');

/**
 * Whether a proposal can still be approved: it was made against the set that is active now (D-9).
 * The server answers `DIAGNOSIS_AI_ROLLOUT_STALE` otherwise.
 */
export const stillCurrent = (
  rollout: Pick<AiRolloutResponse, 'base_rollout_id'>,
  active: Pick<AiRolloutResponse, 'ai_rollout_id'> | null,
): boolean => rollout.base_rollout_id === (active?.ai_rollout_id ?? null);

/**
 * The earlier rollouts a rollback may return to (D-8): superseded, with the model that runs now
 * (the server refuses a model switch) and a prompt or a rule that differs from the active set.
 * Among the rollouts read only: the 50 newest.
 */
export function rollbackTargets(
  rollouts: readonly AiRolloutResponse[],
  active: AiRolloutResponse,
): readonly AiRolloutResponse[] {
  return rollouts.filter((rollout) => {
    if (rollout.status !== 'SUPERSEDED') return false;
    const change = changeOf(active, rollout);
    return !change.model && (change.prompt || change.rule);
  });
}

/**
 * Who may decide a proposal (founder round 27): the proposer may not approve, and may withdraw
 * (decline) their own; another holder of the decide key may approve or decline. Presentation only;
 * the server enforces it (`DIAGNOSIS_AI_ROLLOUT_SECOND_PERSON_REQUIRED`).
 */
export function decisionsFor(
  rollout: Pick<AiRolloutResponse, 'status' | 'proposed_by'>,
  me: string | undefined,
): { readonly approve: boolean; readonly decline: boolean } {
  if (me === undefined || rollout.status !== 'PROPOSED') return { approve: false, decline: false };
  return { approve: rollout.proposed_by !== me, decline: true };
}

// registering a version (D-10) -------------------------------------------------------------------

export interface ContentDraft {
  readonly key: string;
  readonly number: string;
  readonly checksum: string;
}
export const EMPTY_CONTENT: ContentDraft = Object.freeze({ key: '', number: '', checksum: '' });

/** The problem of each field, so each is said beside its own field (review m-3). */
export function contentProblems(
  draft: ContentDraft,
): Record<keyof ContentDraft, string | undefined> {
  return {
    key: CONTENT_KEY.test(draft.key)
      ? undefined
      : 'The key starts with a lower-case letter and holds lower-case letters, digits and . _ - only, at most 64 characters.',
    number: WHOLE.test(draft.number) ? undefined : 'The version number is a whole number from 1.',
    checksum: CHECKSUM.test(draft.checksum)
      ? undefined
      : 'The checksum is the SHA-256 of the content: 64 characters, digits and lower-case a to f.',
  };
}
export function contentProblem(draft: ContentDraft): string | undefined {
  const problems = contentProblems(draft);
  return problems.key ?? problems.number ?? problems.checksum;
}

export interface ModelDraft {
  readonly modelKey: string;
  readonly label: string;
}
export const EMPTY_MODEL: ModelDraft = Object.freeze({ modelKey: '', label: '' });

export function modelProblems(draft: ModelDraft): Record<keyof ModelDraft, string | undefined> {
  return {
    modelKey: MODEL_KEY.test(draft.modelKey)
      ? undefined
      : 'The model key holds lower-case letters, digits and . _ - only, at most 128 characters.',
    label: VERSION_LABEL.test(draft.label)
      ? undefined
      : 'The label holds letters, digits and . _ - only, at most 64 characters.',
  };
}
export function modelProblem(draft: ModelDraft): string | undefined {
  const problems = modelProblems(draft);
  return problems.modelKey ?? problems.label;
}

/**
 * The provider a model registration names (D-10; AC-3): the provider of the model that runs now,
 * never a typed value. Undefined when no set is active or its model is not among the versions read:
 * the form is then not offered.
 */
export function providerOf(
  active: VersionSet | null,
  versions: AiVersionListResponse,
): string | undefined {
  if (active === null) return undefined;
  return versions.models.find((v) => v.model_version_id === active.model_version_id)?.provider_key;
}
