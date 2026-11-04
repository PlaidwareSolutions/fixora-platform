import { randomUUID } from 'node:crypto';

import { type Transaction, jsonParam } from '@fixora/platform-database';

import {
  assertThat,
  isCode,
  isConfidence,
  isDate,
  isPositiveInt,
  isRecord,
  isToken,
  isUuid,
} from '../../domain/value-objects/checks.js';
import type {
  AIAnalysisAggregate,
  AnalysisRepository,
  NewAIAnalysis,
} from '../../domain/aggregates/model.js';
import { isAnalysisOutcome, isFindingSource } from '../../domain/value-objects/vocabulary.js';
import {
  type AnalysisRow,
  type FindingRow,
  type HypothesisRow,
  ANALYSIS_COLUMNS,
  toAnalysis,
  toFinding,
  toHypothesis,
} from './rows.js';
import { assertTransaction, write } from './sql.js';

/**
 * The AIAnalysis repository (FIX-DIAG-001 decisions D-5, D-7, D-8, D-10): an analysis with its
 * hypotheses and safety findings, written once and never updated (migration `0021` refuses an
 * UPDATE; this interface has no update method). Provider, model, prompt and rule versions, the input
 * references and the property-context version are required here and again by the table
 * (invariant 2). A human review is another repository and another table (invariant 1).
 */

const INSERT_ANALYSIS_SQL = `INSERT INTO diagnosis.ai_analyses
  (id, diagnostic_case_id, provider_key, model_version_id, prompt_version_id, rule_version_id,
   input_references, property_context_version, outcome, confidence, recorded_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`;
const INSERT_HYPOTHESIS_SQL = `INSERT INTO diagnosis.ai_hypotheses
  (id, ai_analysis_id, rank, hypothesis_code, confidence, recorded_at) VALUES ($1, $2, $3, $4, $5, $6)`;
const INSERT_FINDING_SQL = `INSERT INTO diagnosis.safety_findings
  (id, ai_analysis_id, finding_code, source_type, rule_version_id, confidence, recorded_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7)`;
const SELECT_ANALYSIS_SQL = `SELECT ${ANALYSIS_COLUMNS} FROM diagnosis.ai_analyses WHERE id = $1`;
const SELECT_ANALYSES_SQL = `SELECT ${ANALYSIS_COLUMNS} FROM diagnosis.ai_analyses
  WHERE diagnostic_case_id = $1 ORDER BY recorded_at, id`;
const SELECT_HYPOTHESES_SQL = `SELECT id, rank, hypothesis_code, confidence, recorded_at
  FROM diagnosis.ai_hypotheses WHERE ai_analysis_id = $1 ORDER BY rank`;
const SELECT_FINDINGS_SQL = `SELECT id, finding_code, source_type, rule_version_id, confidence, recorded_at
  FROM diagnosis.safety_findings WHERE ai_analysis_id = $1 ORDER BY finding_code COLLATE "C", id`;

export function createAnalysisRepository(): AnalysisRepository {
  async function hydrate(tx: Transaction, row: AnalysisRow): Promise<AIAnalysisAggregate> {
    const hypotheses = await tx.query<HypothesisRow>(SELECT_HYPOTHESES_SQL, [row.id]);
    const findings = await tx.query<FindingRow>(SELECT_FINDINGS_SQL, [row.id]);
    return Object.freeze({
      analysis: toAnalysis(row),
      hypotheses: Object.freeze(hypotheses.rows.map(toHypothesis)),
      safetyFindings: Object.freeze(findings.rows.map(toFinding)),
    });
  }

  return Object.freeze<AnalysisRepository>({
    async recordAnalysis(tx: Transaction, input: NewAIAnalysis): Promise<AIAnalysisAggregate> {
      const operation = 'recordAnalysis';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.diagnosticCaseId), operation, 'diagnosticCaseId', 'a lowercase uuid');
      assertThat(isToken(input.providerKey), operation, 'providerKey', 'a lower-case token');
      assertThat(isUuid(input.modelVersionId), operation, 'modelVersionId', 'a lowercase uuid');
      assertThat(isUuid(input.promptVersionId), operation, 'promptVersionId', 'a lowercase uuid');
      assertThat(isUuid(input.ruleVersionId), operation, 'ruleVersionId', 'a lowercase uuid');
      assertThat(
        Array.isArray(input.inputReferences) &&
          input.inputReferences.length >= 1 &&
          input.inputReferences.every((r) => isRecord(r) && isToken(r.kind) && isUuid(r.id)),
        operation,
        'inputReferences',
        'a non-empty list of { kind, id }',
      );
      assertThat(
        isPositiveInt(input.propertyContextVersion),
        operation,
        'propertyContextVersion',
        'a positive integer',
      );
      assertThat(isAnalysisOutcome(input.outcome), operation, 'outcome', 'a known outcome');
      assertThat(
        input.confidence === undefined ||
          input.confidence === null ||
          isConfidence(input.confidence),
        operation,
        'confidence',
        'null or 0..1',
      );
      assertThat(isDate(input.recordedAt), operation, 'recordedAt', 'a Date');
      for (const h of input.hypotheses ?? []) {
        assertThat(isPositiveInt(h.rank), operation, 'hypotheses.rank', 'a positive integer');
        assertThat(
          isCode(h.hypothesisCode),
          operation,
          'hypotheses.hypothesisCode',
          'an upper-case code',
        );
        assertThat(
          h.confidence === undefined || h.confidence === null || isConfidence(h.confidence),
          operation,
          'hypotheses.confidence',
          'null or 0..1',
        );
      }
      for (const f of input.safetyFindings ?? []) {
        assertThat(
          isCode(f.findingCode),
          operation,
          'safetyFindings.findingCode',
          'an upper-case code',
        );
        assertThat(
          isFindingSource(f.sourceType),
          operation,
          'safetyFindings.sourceType',
          'a known source',
        );
        assertThat(
          f.ruleVersionId === undefined || f.ruleVersionId === null || isUuid(f.ruleVersionId),
          operation,
          'safetyFindings.ruleVersionId',
          'a uuid or null',
        );
        assertThat(
          f.confidence === undefined || f.confidence === null || isConfidence(f.confidence),
          operation,
          'safetyFindings.confidence',
          'null or 0..1',
        );
      }

      await write(tx, INSERT_ANALYSIS_SQL, [
        id,
        input.diagnosticCaseId,
        input.providerKey,
        input.modelVersionId,
        input.promptVersionId,
        input.ruleVersionId,
        jsonParam(input.inputReferences.map((r) => ({ kind: r.kind, id: r.id }))),
        input.propertyContextVersion,
        input.outcome,
        input.confidence ?? null,
        input.recordedAt,
      ]);
      for (const h of input.hypotheses ?? []) {
        await write(tx, INSERT_HYPOTHESIS_SQL, [
          randomUUID(),
          id,
          h.rank,
          h.hypothesisCode,
          h.confidence ?? null,
          input.recordedAt,
        ]);
      }
      for (const f of input.safetyFindings ?? []) {
        await write(tx, INSERT_FINDING_SQL, [
          randomUUID(),
          id,
          f.findingCode,
          f.sourceType,
          f.ruleVersionId ?? null,
          f.confidence ?? null,
          input.recordedAt,
        ]);
      }
      const stored = (await tx.query<AnalysisRow>(SELECT_ANALYSIS_SQL, [id])).rows[0];
      if (stored === undefined)
        throw new Error(`${operation}: the recorded analysis cannot be read`);
      return hydrate(tx, stored);
    },

    async loadAnalysis(tx: Transaction, id: string): Promise<AIAnalysisAggregate | undefined> {
      assertTransaction(tx, 'loadAnalysis');
      assertThat(isUuid(id), 'loadAnalysis', 'id', 'a lowercase uuid');
      const row = (await tx.query<AnalysisRow>(SELECT_ANALYSIS_SQL, [id])).rows[0];
      return row === undefined ? undefined : hydrate(tx, row);
    },

    async listAnalyses(
      tx: Transaction,
      diagnosticCaseId: string,
    ): Promise<readonly AIAnalysisAggregate[]> {
      assertTransaction(tx, 'listAnalyses');
      assertThat(isUuid(diagnosticCaseId), 'listAnalyses', 'diagnosticCaseId', 'a lowercase uuid');
      const rows = (await tx.query<AnalysisRow>(SELECT_ANALYSES_SQL, [diagnosticCaseId])).rows;
      const out: AIAnalysisAggregate[] = [];
      for (const row of rows) out.push(await hydrate(tx, row));
      return Object.freeze(out);
    },
  });
}

export const analysisRepository: AnalysisRepository = createAnalysisRepository();
