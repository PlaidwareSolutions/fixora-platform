import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { systemActorId } from '@fixora/platform-events';
import { describe, expect, test } from 'vitest';

import {
  INTELLIGENCE_EVENTS,
  MODEL_EVALUATION_RECORDED,
  PROJECTION_REBUILT,
} from '../../contracts/events.js';
import type { EventProjection, ModelEvaluation } from '../../domain/aggregates/model.js';
import { contracts } from './application.test-support.js';
import {
  FORBIDDEN_PAYLOAD_KEYS,
  modelEvaluationRecordedEvent,
  projectionRebuiltEvent,
} from './intelligence-events.js';
import { DEFAULT_INTELLIGENCE_JOB_SETTINGS, validateIntelligenceJobSettings } from './jobs.js';

/**
 * FIX-INT-004 plan section 4: the two event builders against the registered contracts. A payload
 * names an Intelligence record and version record ids only: never the person, the case, a source
 * event or the code of a stage.
 */
const actor = Object.freeze({
  type: 'system' as const,
  actorId: systemActorId('intelligence.evaluation-prediction'),
});
const NEEDLE_USER = randomUUID();
const NEEDLE_CASE = randomUUID();
const NEEDLE_SOURCE = randomUUID();
const written = new Date('2026-12-09T10:00:00.000Z');

const evaluation = (overrides: Partial<ModelEvaluation> = {}): ModelEvaluation => ({
  id: randomUUID(),
  diagnosticCaseId: NEEDLE_CASE,
  subjectUserId: NEEDLE_USER,
  consentCheckedAt: written,
  prediction: {
    outcome: 'RESULT_READY',
    classification: null,
    confidence: null,
    modelVersionId: randomUUID(),
    promptVersionId: null,
    ruleVersionId: randomUUID(),
    sourceEventId: NEEDLE_SOURCE,
    at: new Date('2026-12-08T09:00:00.000Z'),
  },
  humanReview: null,
  technicianConfirmation: null,
  finalOutcome: null,
  createdAt: written,
  updatedAt: written,
  ...overrides,
});

const projection = (overrides: Partial<EventProjection> = {}): EventProjection => ({
  id: randomUUID(),
  projectionKey: 'OPERATIONAL_EVENT_COUNTS',
  state: 'CURRENT',
  stateChangedAt: written,
  lastSourceEventId: NEEDLE_SOURCE,
  lastSourceOccurredAt: written,
  version: 4,
  createdAt: written,
  updatedAt: written,
  ...overrides,
});

/** The registered payload schema of one of the two events, as its file holds it. */
const schemaOf = (eventType: string): string =>
  readFileSync(
    new URL(
      `../../../../../contracts/events/intelligence/${eventType.split('.').at(-1) ?? ''}.v1.schema.json`,
      import.meta.url,
    ),
    'utf8',
  );

describe('FIX-INT-004: the Intelligence event builders', () => {
  test('both events have a registered version 1 contract', () => {
    for (const event of INTELLIGENCE_EVENTS) {
      expect(contracts.byType.has(event.eventType)).toBe(true);
      expect(JSON.parse(schemaOf(event.eventType))).toMatchObject({ additionalProperties: false });
      expect(event.version).toBe(1);
    }
  });

  test('MODEL_EVALUATION_RECORDED: the record, the stage, the version record ids and the instant of the write', () => {
    const row = evaluation();
    const event = modelEvaluationRecordedEvent(actor, row, 'AI_PREDICTION');
    expect(event).toMatchObject({
      event_type: MODEL_EVALUATION_RECORDED.eventType,
      event_version: 1,
      producer: 'intelligence',
      aggregate_type: 'ModelEvaluation',
      aggregate_id: row.id,
      occurred_at: written,
      actor_type: 'system',
      actor_id: actor.actorId,
      market_id: null,
      causation_id: null,
    });
    expect(event.payload).toEqual({
      model_evaluation_id: row.id,
      stage: 'AI_PREDICTION',
      model_version_id: row.prediction.modelVersionId,
      prompt_version_id: null,
      rule_version_id: row.prediction.ruleVersionId,
      recorded_at: written.toISOString(),
    });
    expect(Object.isFrozen(event) && Object.isFrozen(event.payload)).toBe(true);
  });

  test('a later stage is announced only when the row holds it; an unknown stage is refused', () => {
    const stage = { code: 'RESULT_READY', sourceEventId: NEEDLE_SOURCE, at: written };
    for (const [name, field] of [
      ['HUMAN_REVIEW', 'humanReview'],
      ['TECHNICIAN_CONFIRMATION', 'technicianConfirmation'],
      ['FINAL_OUTCOME', 'finalOutcome'],
    ] as const) {
      expect(() => modelEvaluationRecordedEvent(actor, evaluation(), name)).toThrow(TypeError);
      const event = modelEvaluationRecordedEvent(actor, evaluation({ [field]: stage }), name);
      expect(event.payload).toMatchObject({ stage: name });
    }
    expect(() =>
      modelEvaluationRecordedEvent(actor, evaluation(), 'constructor' as 'HUMAN_REVIEW'),
    ).toThrow(TypeError);
  });

  test('PROJECTION_REBUILT: only a CURRENT projection, with its key and the instant it became current', () => {
    const row = projection();
    const event = projectionRebuiltEvent(actor, row);
    expect(event).toMatchObject({
      event_type: PROJECTION_REBUILT.eventType,
      aggregate_type: 'EventProjection',
      aggregate_id: row.id,
      occurred_at: written,
    });
    expect(event.payload).toEqual({
      event_projection_id: row.id,
      projection_key: 'OPERATIONAL_EVENT_COUNTS',
      rebuilt_at: written.toISOString(),
    });
    for (const state of ['PENDING', 'STALE', 'REBUILDING'] as const) {
      expect(() => projectionRebuiltEvent(actor, projection({ state }))).toThrow(TypeError);
    }
  });

  test('no payload names the person, the case, a source event or a code, and the contracts admit no such field', () => {
    const stage = { code: 'NEEDLE_CODE', sourceEventId: NEEDLE_SOURCE, at: written };
    const events = [
      modelEvaluationRecordedEvent(actor, evaluation({ humanReview: stage }), 'HUMAN_REVIEW'),
      projectionRebuiltEvent(actor, projection()),
    ];
    for (const event of events) {
      const text = JSON.stringify(event);
      for (const needle of [NEEDLE_USER, NEEDLE_CASE, NEEDLE_SOURCE, 'NEEDLE_CODE']) {
        expect(text).not.toContain(needle);
      }
      expect(Object.keys(event.payload).filter((k) => FORBIDDEN_PAYLOAD_KEYS.includes(k))).toEqual(
        [],
      );
      const schema = schemaOf(event.event_type);
      for (const key of FORBIDDEN_PAYLOAD_KEYS) expect(schema).not.toContain(`"${key}"`);
    }
  });
});

describe('FIX-INT-004 plan section 6: the job settings', () => {
  test('the defaults are valid and frozen', () => {
    expect(validateIntelligenceJobSettings(DEFAULT_INTELLIGENCE_JOB_SETTINGS)).toEqual(
      DEFAULT_INTELLIGENCE_JOB_SETTINGS,
    );
    expect(Object.isFrozen(DEFAULT_INTELLIGENCE_JOB_SETTINGS)).toBe(true);
  });

  test('each setting out of range is refused by name, never by value', () => {
    const base = DEFAULT_INTELLIGENCE_JOB_SETTINGS;
    for (const [setting, bad] of [
      ['intervalMs', 999],
      ['intervalMs', 3_600_001],
      ['runBoundMs', 0],
      ['runBoundMs', 1.5],
      ['pageSize', 0],
      ['pageSize', 1_001],
      ['settleMs', -1],
      ['settleMs', '21600000'],
    ] as const) {
      const attempt = () => validateIntelligenceJobSettings({ ...base, [setting]: bad });
      expect(attempt, setting).toThrow(TypeError);
      expect(attempt, setting).toThrow(setting);
      expect(attempt, setting).not.toThrow(String(bad));
    }
    expect(() => validateIntelligenceJobSettings(null)).toThrow('intervalMs');
  });
});
