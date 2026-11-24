import { definePolicy } from '@fixora/platform-policy';

/**
 * The completion evidence conditions of OD-W5-08 (founder round 17, option B: one list for all
 * bookable trades, held as versioned governed configuration; ADR-0010 PE-17, PE-22, PE-25;
 * FIX-SVC-002 review M4). Structure only: the minimum number of verified evidence objects of each
 * kind is a parameter of a policy version, never a constant here; a version's values are entered,
 * approved by a second person and activated per environment. With no active version evaluation
 * fails closed and completion reaches a person, as before. A version that requires nothing (every
 * minimum zero) is not a list of conditions and denies (FIX-SVC-003 D-7: completion is never
 * allowed by default). Checklist items and waivers are not part of it (a waiver is a person's
 * recorded manual action, OD-W5-08; not built). The context carries counts and an id only.
 */
const KINDS = Object.freeze([
  ['before_count', 'minimumBeforeCount', 'BEFORE_EVIDENCE_SHORT'],
  ['after_count', 'minimumAfterCount', 'AFTER_EVIDENCE_SHORT'],
  ['scope_change_count', 'minimumScopeChangeCount', 'SCOPE_CHANGE_EVIDENCE_SHORT'],
  ['completion_count', 'minimumCompletionCount', 'COMPLETION_EVIDENCE_SHORT'],
] as const);

/** The counts are of verified evidence objects; the upper bound is input hygiene, not a rule. */
export const contextSchema = {
  type: 'object',
  additionalProperties: false,
  required: [
    'work_order_id',
    'before_count',
    'after_count',
    'scope_change_count',
    'completion_count',
  ],
  properties: {
    work_order_id: { type: 'string', format: 'uuid' },
    before_count: { type: 'integer', minimum: 0, maximum: 100000 },
    after_count: { type: 'integer', minimum: 0, maximum: 100000 },
    scope_change_count: { type: 'integer', minimum: 0, maximum: 100000 },
    completion_count: { type: 'integer', minimum: 0, maximum: 100000 },
  },
};

const field = (context: unknown, name: string): number | undefined => {
  if (typeof context !== 'object' || context === null) return undefined;
  const value = (context as Record<string, unknown>)[name];
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
};

export const completionEvidencePolicy = definePolicy({
  name: 'service.completion-evidence',
  owner: 'service-execution',
  description:
    'The minimum number of verified work-order evidence objects of each kind a technician completion needs (OD-W5-08).',
  parameters: {
    minimumBeforeCount: 'integer',
    minimumAfterCount: 'integer',
    minimumScopeChangeCount: 'integer',
    minimumCompletionCount: 'integer',
  },
  reasons: [
    'CONDITIONS_MET',
    'BEFORE_EVIDENCE_SHORT',
    'AFTER_EVIDENCE_SHORT',
    'SCOPE_CHANGE_EVIDENCE_SHORT',
    'COMPLETION_EVIDENCE_SHORT',
    'CONDITIONS_EMPTY',
    'VALUES_INVALID',
  ],
  evaluate: (context, values) => {
    const minimums = KINDS.map(([, parameter]) => values[parameter]);
    if (minimums.some((m) => !Number.isSafeInteger(m) || m < 0)) {
      return { outcome: 'deny', reasons: ['VALUES_INVALID'] };
    }
    if (minimums.every((m) => m === 0)) return { outcome: 'deny', reasons: ['CONDITIONS_EMPTY'] };
    const short: string[] = [];
    for (const [contextField, parameter, reason] of KINDS) {
      const have = field(context, contextField);
      if (have === undefined) return { outcome: 'deny', reasons: ['VALUES_INVALID'] };
      if (have < values[parameter]) short.push(reason);
    }
    return short.length === 0
      ? { outcome: 'allow', reasons: ['CONDITIONS_MET'] }
      : { outcome: 'deny', reasons: short };
  },
});

/** The policy name `CompleteWork` evaluates. */
export const COMPLETION_EVIDENCE_POLICY_NAME = 'service.completion-evidence';
