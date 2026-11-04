import {
  isCode,
  isConfidence,
  isPositiveInt,
  isRecord,
  isToken,
  isUuid,
} from './checks.js';
import {
  type AnalysisOutcome,
  type FindingSource,
  isAnalysisOutcome,
  isFindingSource,
} from './vocabulary.js';

/**
 * The shape validator of `RecordAIAnalysis` (FIX-DIAG-002 decision D-14; invariants 2 and 4). A
 * provider's output is `unknown` until `readAnalysisSubmission` accepts it: a closed set of keys, a
 * closed outcome, the three version ids, a non-empty list of input references and the
 * property-context version. Anything else is `undefined` and is never stored; the caller routes the
 * case to review. The reader never returns, logs or echoes the rejected value. It checks shape only:
 * that the version ids exist, that the provider matches the model and that the property-context
 * version is not older than the case's are the command's database checks.
 */

export const MAX_INPUT_REFERENCES = 64;
export const MAX_HYPOTHESES = 16;
export const MAX_FINDINGS = 16;

export interface AnalysisSubmission {
  readonly outcome: AnalysisOutcome;
  readonly providerKey: string;
  readonly modelVersionId: string;
  readonly promptVersionId: string;
  readonly ruleVersionId: string;
  readonly inputReferences: readonly { readonly kind: string; readonly id: string }[];
  readonly propertyContextVersion: number;
  readonly confidence: number | null;
  readonly hypotheses: readonly {
    readonly rank: number;
    readonly hypothesisCode: string;
    readonly confidence: number | null;
  }[];
  readonly safetyFindings: readonly {
    readonly findingCode: string;
    readonly sourceType: FindingSource;
    readonly ruleVersionId: string | null;
    readonly confidence: number | null;
  }[];
}

const KEYS = [
  'outcome',
  'providerKey',
  'modelVersionId',
  'promptVersionId',
  'ruleVersionId',
  'inputReferences',
  'propertyContextVersion',
  'confidence',
  'hypotheses',
  'safetyFindings',
] as const;
const REQUIRED = [
  'outcome',
  'providerKey',
  'modelVersionId',
  'promptVersionId',
  'ruleVersionId',
  'inputReferences',
  'propertyContextVersion',
] as const;

function plain(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && !Array.isArray(value);
}

function onlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

const optionalConfidence = (value: unknown): number | null | undefined =>
  value === undefined || value === null ? null : isConfidence(value) ? value : undefined;

export function readAnalysisSubmission(raw: unknown): AnalysisSubmission | undefined {
  if (!plain(raw) || !onlyKeys(raw, KEYS)) return undefined;
  if (REQUIRED.some((key) => raw[key] === undefined)) return undefined;
  const { outcome, providerKey, modelVersionId, promptVersionId, ruleVersionId } = raw;
  if (
    !isAnalysisOutcome(outcome) ||
    !isToken(providerKey) ||
    !isUuid(modelVersionId) ||
    !isUuid(promptVersionId) ||
    !isUuid(ruleVersionId) ||
    !isPositiveInt(raw.propertyContextVersion)
  ) {
    return undefined;
  }
  const refs = raw.inputReferences;
  if (!Array.isArray(refs) || refs.length < 1 || refs.length > MAX_INPUT_REFERENCES) return undefined;
  const inputReferences: { kind: string; id: string }[] = [];
  for (const ref of refs as unknown[]) {
    if (!plain(ref) || !onlyKeys(ref, ['kind', 'id']) || !isToken(ref.kind) || !isUuid(ref.id)) {
      return undefined;
    }
    inputReferences.push(Object.freeze({ kind: ref.kind, id: ref.id }));
  }
  const confidence = optionalConfidence(raw.confidence);
  if (confidence === undefined) return undefined;

  const hypothesesRaw = raw.hypotheses === undefined ? [] : raw.hypotheses;
  if (!Array.isArray(hypothesesRaw) || hypothesesRaw.length > MAX_HYPOTHESES) return undefined;
  const hypotheses: AnalysisSubmission['hypotheses'][number][] = [];
  for (const item of hypothesesRaw as unknown[]) {
    if (!plain(item) || !onlyKeys(item, ['rank', 'hypothesisCode', 'confidence'])) return undefined;
    const itemConfidence = optionalConfidence(item.confidence);
    if (!isPositiveInt(item.rank) || !isCode(item.hypothesisCode) || itemConfidence === undefined) {
      return undefined;
    }
    hypotheses.push(
      Object.freeze({
        rank: item.rank,
        hypothesisCode: item.hypothesisCode,
        confidence: itemConfidence,
      }),
    );
  }
  if (new Set(hypotheses.map((h) => h.rank)).size !== hypotheses.length) return undefined;

  const findingsRaw = raw.safetyFindings === undefined ? [] : raw.safetyFindings;
  if (!Array.isArray(findingsRaw) || findingsRaw.length > MAX_FINDINGS) return undefined;
  const safetyFindings: AnalysisSubmission['safetyFindings'][number][] = [];
  for (const item of findingsRaw as unknown[]) {
    if (
      !plain(item) ||
      !onlyKeys(item, ['findingCode', 'sourceType', 'ruleVersionId', 'confidence'])
    ) {
      return undefined;
    }
    const itemConfidence = optionalConfidence(item.confidence);
    const rule = item.ruleVersionId === undefined ? null : item.ruleVersionId;
    if (
      !isCode(item.findingCode) ||
      !isFindingSource(item.sourceType) ||
      (rule !== null && !isUuid(rule)) ||
      itemConfidence === undefined
    ) {
      return undefined;
    }
    safetyFindings.push(
      Object.freeze({
        findingCode: item.findingCode,
        sourceType: item.sourceType,
        ruleVersionId: rule,
        confidence: itemConfidence,
      }),
    );
  }

  return Object.freeze({
    outcome,
    providerKey,
    modelVersionId,
    promptVersionId,
    ruleVersionId,
    inputReferences: Object.freeze(inputReferences),
    propertyContextVersion: raw.propertyContextVersion,
    confidence,
    hypotheses: Object.freeze(hypotheses),
    safetyFindings: Object.freeze(safetyFindings),
  });
}
