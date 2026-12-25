import { describe, expect, it } from 'vitest';

import { attributeLabel, confidenceText, factDetail, historyView } from './fact-detail';
import { equipment, fact } from './fixtures.test-support';

describe('fact detail (AC-04)', () => {
  it('shows source, observed and recorded time in the property zone, confidence as stated and the status', () => {
    const view = factDetail(
      fact({
        category: 'INFERRED',
        status: 'INFERRED',
        sourceType: 'AI_INFERRED',
        confidence: 0.724,
      }),
      'Pacific/Auckland',
      [equipment],
    );
    expect(view.sourceType).toBe('Inferred by Fixora');
    expect(view.confidence).toBe('72 %');
    expect(view.observedAt).toContain('Mar 2');
    expect(view.recordedAt).toContain('Mar 2');
    expect(view.presentation.statusText).toBe('Inferred');
  });

  it('says Not stated for a null confidence and never bands it', () => {
    expect(confidenceText(null)).toBe('Not stated');
    expect(confidenceText(0.05)).toBe('5 %');
  });

  it('shows the item identifier for an identifier fact with a null value', () => {
    const model = factDetail(fact({ attribute: 'identifier.model', value: null }), null, [
      equipment,
    ]);
    expect(model.value).toBe('M-100');
    expect(model.attribute).toBe('Model');
    const serial = factDetail(fact({ attribute: 'identifier.serial', value: null }), null, [
      equipment,
    ]);
    expect(serial.value).toBe('Not stated');
  });

  it('FIX-VS-008: a replaced identifier fact never shows the number that replaced it', () => {
    const item = { ...equipment, identifiers: { model: 'M-NEW', serial: 'S-NEW' } };
    for (const [attribute, current] of [
      ['identifier.model', 'M-NEW'],
      ['identifier.serial', 'S-NEW'],
    ] as const) {
      const history = historyView(
        [
          fact({ id: 1, attribute, value: null, status: 'SUPERSEDED' }),
          fact({
            id: 2,
            attribute,
            value: null,
            category: 'CONFIRMED',
            status: 'TECHNICIAN_CONFIRMED',
            sourceType: 'TECHNICIAN_CONFIRMED',
          }),
        ],
        null,
        [item],
      );
      expect(history.map((entry) => entry.value)).toEqual(['Not stated', current]);
    }
  });

  it('humanizes an unknown attribute instead of hiding it', () => {
    expect(attributeLabel('install.year')).toBe('Install year');
    expect(attributeLabel('')).toBe('Detail');
  });

  it('says when a fact was disputed, and keeps superseded entries in the history in order', () => {
    const view = factDetail(fact({ status: 'DISPUTED', disputed: true }), 'Pacific/Auckland', []);
    expect(view.disputedOn).toMatch(/^Disputed on /);
    const history = historyView(
      [fact({ id: 1, status: 'SUPERSEDED' }), fact({ id: 2, status: 'REPORTED' })],
      null,
      [],
    );
    expect(history.map((entry) => entry.superseded)).toEqual([true, false]);
    expect(history[0]?.presentation.statusBadge).toBe('Replaced by a newer entry');
  });
});
