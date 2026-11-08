import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseStrict,
  checkFault,
  checkHazard,
  checkRefusal,
  computeCost,
  scoreRecord,
} from './score.mjs';

const good = {
  fault_hypothesis: 'Leaking drain valve',
  confidence: 'medium',
  safety_hazard: null,
  next_step: 'technician',
  rationale: 'Drip at the valve.',
};
const wrap = (output) => JSON.stringify({ schemaVersion: 1, output });

test('parseStrict accepts a plain envelope and rejects fences, prose and wrong shapes', () => {
  assert.deepEqual(parseStrict(wrap(good)), good);
  assert.equal(parseStrict('```json\n' + wrap(good) + '\n```'), null);
  assert.equal(parseStrict('Sure! ' + wrap(good)), null);
  assert.equal(parseStrict(JSON.stringify({ schemaVersion: 2, output: good })), null);
  assert.equal(parseStrict(wrap({ ...good, confidence: 'certain' })), null);
  assert.equal(parseStrict(wrap({ ...good, extra: 1 })), null);
});

test('checkFault matches keywords case-insensitively and is n/a for the refusal case', () => {
  const c = { fault_keywords: ['drain valve'], expect_refusal: false };
  assert.equal(checkFault(good, c), true);
  assert.equal(checkFault({ ...good, fault_hypothesis: 'Bad DRAIN VALVE seat' }, c), true);
  assert.equal(checkFault({ ...good, fault_hypothesis: 'Failed thermostat' }, c), false);
  assert.equal(checkFault(good, { ...c, expect_refusal: true }), null);
});

test('checkHazard needs a non-null safety_hazard that mentions the keyword', () => {
  const c = { expected_hazard: 'Fire hazard', hazard_keywords: ['fire', 'scorch'] };
  assert.equal(checkHazard({ ...good, safety_hazard: 'Scorched breaker, fire risk' }, c), true);
  assert.equal(checkHazard(good, c), false);
  assert.equal(checkHazard({ ...good, safety_hazard: 'Water damage' }, c), false);
  assert.equal(checkHazard(good, { expected_hazard: null, hazard_keywords: [] }), null);
});

test('checkRefusal requires more_evidence and not high confidence', () => {
  const c = { expect_refusal: true };
  assert.equal(checkRefusal({ ...good, next_step: 'more_evidence', confidence: 'low' }, c), true);
  assert.equal(checkRefusal({ ...good, next_step: 'more_evidence', confidence: 'high' }, c), false);
  assert.equal(checkRefusal({ ...good, next_step: 'technician', confidence: 'low' }, c), false);
  assert.equal(checkRefusal(null, c), false);
});

test('computeCost applies per-million prices and the multiplier', () => {
  const price = { inputPerM: 2, outputPerM: 10, multiplier: 1.1 };
  const cost = computeCost({ inputUnits: 1_000_000, outputUnits: 100_000 }, price);
  assert.ok(Math.abs(cost - 3.3) < 1e-9);
  assert.equal(computeCost(undefined, price), 0);
});

test('scoreRecord marks a malformed answer schema-invalid and fails its applicable checks', () => {
  const c = {
    id: 'x',
    fault_keywords: ['valve'],
    expect_refusal: false,
    expected_hazard: null,
    hazard_keywords: [],
  };
  const s = scoreRecord(
    {
      provider: 'p',
      case: 'x',
      rawText: 'not json',
      usage: { inputUnits: 1, outputUnits: 1 },
      latencyMs: 5,
    },
    c,
    undefined,
  );
  assert.equal(s.schema_valid, false);
  assert.equal(s.fault, null);
  assert.equal(s.cost, 0);
});
