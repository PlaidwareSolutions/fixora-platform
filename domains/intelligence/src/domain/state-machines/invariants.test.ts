import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import * as publicContract from '../../contracts/public.js';
import {
  boundaryFindings,
  importFindingsFor,
} from '../../infrastructure/repositories/boundary-scan.test-support.js';
import { assignmentFor } from './experiment-operations.js';
import {
  HEAD,
  IDS,
  VARIANTS,
  definition,
  evaluation,
  experiment,
  factInput,
  later,
  projection,
  valueInput,
} from './fixtures.test-support.js';
import { derivedFact, metricValueFor, stageRecordFor } from './invariant-rules.js';
import { completeRebuild } from './projection-operations.js';
import { stripComments } from './strip-comments.test-support.js';
import { MACHINES } from './transitions.js';

/**
 * Intelligence specification section 6, invariants 1 to 6, each as a tested rule (FIX-INT-003
 * decision D-10; AC-2). Each block names the rule it holds; plan section 8 breaks each by hand.
 */

function refusal(run: () => unknown): { code: string; details: unknown } {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return { code: (error as AppError).code, details: (error as AppError).details };
  }
  throw new Error('expected a refusal');
}

const root = fileURLToPath(new URL('../../', import.meta.url));
const productionSources = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter((name) => name.endsWith('.ts') && !/\.(test|test-support)\.ts$/.test(name))
  .map((name) => ({ name, text: readFileSync(`${root}${name}`, 'utf8') }));

/** A call that could carry a command out of the process: a network, a queue, a socket, a child. */
const TRANSPORT =
  /\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|\bnode:(?:http|https|net|dgram|child_process|worker_threads)\b|\bsendCommand\b|\bdispatch\s*\(/;

describe('invariant 1: analytics never produces a command to another domain (structural)', () => {
  test('the scan covers all of src, the rules included', () => {
    expect(productionSources.length).toBeGreaterThanOrEqual(20);
    expect(productionSources.some((s) => s.name.startsWith('domain/state-machines/'))).toBe(true);
  });

  test('no source imports another domain, a queue, a job runner or a transport', () => {
    for (const { name, text } of productionSources) {
      expect(importFindingsFor(name, text), name).toEqual([]);
      expect(stripComments(text), name).not.toMatch(TRANSPORT);
    }
  });

  test('no SQL names a table outside the intelligence schema', () => {
    for (const { name, text } of productionSources)
      expect(boundaryFindings(text), name).toEqual([]);
  });

  test('the public contract exports no callable: no domain can obtain a decision from analytics', () => {
    for (const [name, value] of Object.entries(publicContract)) {
      expect(typeof value, name).not.toBe('function');
    }
  });

  test('every machine and every operation output names an intelligence aggregate only', () => {
    expect(MACHINES.map((m) => m.aggregate).sort()).toEqual(['EventProjection', 'Experiment']);
    const moved = completeRebuild(projection('REBUILDING'), HEAD);
    expect(Object.keys(moved.change).sort()).toEqual([
      'expectedState',
      'expectedVersion',
      'id',
      'state',
    ]);
    const decision = assignmentFor(experiment('RUNNING'), IDS.subject, VARIANTS);
    expect(Object.keys(decision).sort()).toEqual(['experimentId', 'subjectUserId', 'variantCode']);
  });

  test('the transport scan sees what it must (plants)', () => {
    for (const plant of [
      "await fetch('https://x')",
      "import http from 'node:http';",
      "import { spawn } from 'node:child_process';",
      'bus.dispatch(cmd)',
      'new WebSocket(url)',
    ]) {
      expect(plant).toMatch(TRANSPORT);
    }
    for (const plant of ['const fetched = 1;', "'dispatched'", 'refetch']) {
      expect(plant).not.toMatch(TRANSPORT);
    }
  });
});

describe('invariant 2: a derived fact without a source event reference is refused', () => {
  test('a fact naming its source event passes, frozen', () => {
    const fact = derivedFact(factInput());
    expect(fact).toEqual(factInput());
    expect(Object.isFrozen(fact)).toBe(true);
  });

  test.each([
    ['sourceEventId', { sourceEventId: undefined }],
    ['sourceEventId', { sourceEventId: null }],
    ['sourceEventId', { sourceEventId: '' }],
    ['sourceEventId', { sourceEventId: 'not-a-uuid' }],
    ['sourceEventType', { sourceEventType: undefined }],
    ['sourceEventType', { sourceEventType: '' }],
    ['occurredAt', { occurredAt: undefined }],
    ['occurredAt', { occurredAt: new Date('x') }],
  ] as const)('missing %s: %o', (field, overrides) => {
    expect(refusal(() => derivedFact(factInput(overrides as never)))).toEqual({
      code: 'INTELLIGENCE_SOURCE_EVENT_MISSING',
      details: { field },
    });
  });

  test('a metric value that counted anything names its events; a zero count may name none', () => {
    expect(
      refusal(() => metricValueFor(definition(), computed(), valueInput({ sourceEventIds: [] }))),
    ).toEqual({ code: 'INTELLIGENCE_SOURCE_EVENT_MISSING', details: { field: 'sourceEventIds' } });
    expect(
      refusal(() =>
        metricValueFor(
          definition(),
          computed(),
          valueInput({ sourceEventIds: undefined as never }),
        ),
      ),
    ).toEqual({ code: 'INTELLIGENCE_SOURCE_EVENT_MISSING', details: { field: 'sourceEventIds' } });
    // a ratio of 0 over 3 counted three events
    const ratio = definition({ valueKind: 'RATIO' });
    expect(
      refusal(() =>
        metricValueFor(
          ratio,
          computed(),
          valueInput({ numerator: 0, denominator: 3, sourceEventIds: [] }),
        ),
      ).code,
    ).toBe('INTELLIGENCE_SOURCE_EVENT_MISSING');
    expect(
      metricValueFor(definition(), computed(), valueInput({ numerator: 0, sourceEventIds: [] }))
        .sourceEventIds,
    ).toEqual([]);
  });
});

const computed = (overrides: Partial<{ metricKey: string; definitionVersion: number }> = {}) => ({
  metricKey: 'REQUESTS_SUBMITTED',
  definitionVersion: 2,
  ...overrides,
});

describe('invariant 3: a metric value names the definition version it was computed with', () => {
  test('the value names the loaded definition by id, computed with exactly that version', () => {
    const value = metricValueFor(definition(), computed(), valueInput());
    expect(value.metricDefinitionId).toBe(IDS.definition);
    expect(value.numerator).toBe(2);
    expect(Object.isFrozen(value)).toBe(true);
    expect(Object.isFrozen(value.sourceEventIds)).toBe(true);
  });

  test('no version named is refused (MISSING)', () => {
    for (const named of [
      undefined,
      null,
      {},
      { metricKey: 'REQUESTS_SUBMITTED' },
      { definitionVersion: 2 },
    ]) {
      expect(
        refusal(() => metricValueFor(definition(), named as never, valueInput())),
        JSON.stringify(named),
      ).toEqual({
        code: 'INTELLIGENCE_DEFINITION_VERSION_NOT_NAMED',
        details: { reason: 'MISSING' },
      });
    }
  });

  test('another version or another metric is refused (OTHER_VERSION): no silent drift', () => {
    for (const named of [
      computed({ definitionVersion: 1 }),
      computed({ definitionVersion: 3 }),
      computed({ metricKey: 'OTHER_METRIC' }),
    ]) {
      expect(refusal(() => metricValueFor(definition(), named, valueInput()))).toEqual({
        code: 'INTELLIGENCE_DEFINITION_VERSION_NOT_NAMED',
        details: { reason: 'OTHER_VERSION' },
      });
    }
  });

  test("a shape that is not the version's kind is refused (KIND_MISMATCH)", () => {
    expect(
      refusal(() => metricValueFor(definition(), computed(), valueInput({ denominator: 4 }))),
    ).toEqual({
      code: 'INTELLIGENCE_DEFINITION_VERSION_NOT_NAMED',
      details: { reason: 'KIND_MISMATCH' },
    });
    expect(
      refusal(() => metricValueFor(definition({ valueKind: 'RATIO' }), computed(), valueInput())),
    ).toEqual({
      code: 'INTELLIGENCE_DEFINITION_VERSION_NOT_NAMED',
      details: { reason: 'KIND_MISMATCH' },
    });
    expect(
      metricValueFor(definition({ valueKind: 'RATIO' }), computed(), valueInput({ denominator: 4 }))
        .denominator,
    ).toBe(4);
  });
});

describe('invariant 4: assignment is deterministic per subject and experiment version', () => {
  test('held by assignmentFor and variantFor (experiment-operations.test.ts, assignment.test.ts)', () => {
    const first = assignmentFor(experiment('RUNNING'), IDS.subject, VARIANTS);
    expect(assignmentFor(experiment('RUNNING', { version: 9 }), IDS.subject, VARIANTS)).toEqual(
      first,
    );
  });
});

describe('invariant 5: an evaluation record refuses merged stages', () => {
  const stage = (sourceEventId: string, minutes = 2) => ({
    code: 'CONFIRMED',
    sourceEventId,
    at: later(minutes),
  });

  test('a separate stage, from its own event, is the record written', () => {
    const value = stageRecordFor(
      evaluation(),
      'technicianConfirmation',
      stage(IDS.technicianEvent),
    );
    expect(value).toEqual(stage(IDS.technicianEvent));
    expect(Object.isFrozen(value)).toBe(true);
  });

  test("a stage naming the prediction's or another stage's source event is merged", () => {
    for (const [name, event] of [
      ['technicianConfirmation', IDS.predictionEvent],
      ['technicianConfirmation', IDS.reviewEvent],
      ['finalOutcome', IDS.reviewEvent],
    ] as const) {
      expect(refusal(() => stageRecordFor(evaluation(), name, stage(event)))).toEqual({
        code: 'INTELLIGENCE_STAGES_MERGED',
        details: { stage: name },
      });
    }
    const withTechnician = evaluation({
      technicianConfirmation: stage(IDS.technicianEvent),
    });
    expect(
      refusal(() => stageRecordFor(withTechnician, 'finalOutcome', stage(IDS.technicianEvent)))
        .code,
    ).toBe('INTELLIGENCE_STAGES_MERGED');
    // the stage's own event, rewritten with the same event, is not a merge (write-once is the repository's)
    expect(stageRecordFor(evaluation(), 'humanReview', stage(IDS.reviewEvent, 1))).toEqual(
      stage(IDS.reviewEvent, 1),
    );
  });

  test('a write carrying another stage, or two stages, is merged', () => {
    for (const merged of [
      { ...stage(IDS.finalEvent), finalOutcome: stage(IDS.finalEvent) },
      { ...stage(IDS.finalEvent), humanReview: stage(IDS.reviewEvent) },
      { ...stage(IDS.finalEvent), prediction: {} },
    ]) {
      expect(
        refusal(() => stageRecordFor(evaluation(), 'technicianConfirmation', merged as never)),
      ).toEqual({
        code: 'INTELLIGENCE_STAGES_MERGED',
        details: { stage: 'technicianConfirmation' },
      });
    }
  });

  test('a malformed stage write is the caller TypeError', () => {
    expect(() =>
      stageRecordFor(evaluation(), 'prediction' as never, stage(IDS.finalEvent)),
    ).toThrow(TypeError);
    expect(() =>
      stageRecordFor(evaluation(), 'finalOutcome', {
        ...stage(IDS.finalEvent),
        note: 'x',
      } as never),
    ).toThrow(TypeError);
    expect(() =>
      stageRecordFor(evaluation(), 'finalOutcome', {
        code: 'X',
        sourceEventId: IDS.finalEvent,
      } as never),
    ).toThrow(TypeError);
  });
});

describe('invariant 6: a rebuild replaces a projection only when complete', () => {
  test('held by completeBuild and completeRebuild (projection-operations.test.ts)', () => {
    expect(completeRebuild(projection('REBUILDING'), HEAD).change.state).toBe('CURRENT');
    expect(refusal(() => completeRebuild(projection('REBUILDING', null), HEAD)).code).toBe(
      'INTELLIGENCE_PROJECTION_INCOMPLETE',
    );
  });
});
