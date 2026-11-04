import { describe, expect, it } from 'vitest';

import { enumOf } from './contract-schema.test-support';
import { fact } from './fixtures.test-support';
import {
  CATEGORY_LABELS,
  OTHER_SOURCE,
  SOURCE_TYPE_LABELS,
  STATUS_WORDS,
  presentFact,
} from './provenance';

describe('provenance labels (AC-02, AC-03, AC-11)', () => {
  it('has a label for every enumerated category, status and source type of the contract', () => {
    expect(enumOf('FactResponse', 'category').sort()).toEqual(Object.keys(CATEGORY_LABELS).sort());
    expect(enumOf('FactResponse', 'status').sort()).toEqual(Object.keys(STATUS_WORDS).sort());
    expect(enumOf('FactResponse', 'provenance', 'source_type').sort()).toEqual(
      Object.keys(SOURCE_TYPE_LABELS).sort(),
    );
  });

  it('gives four categories four distinct labels that differ in text and in icon', () => {
    const labels = Object.values(CATEGORY_LABELS);
    expect(new Set(labels.map((l) => l.text)).size).toBe(4);
    expect(new Set(labels.map((l) => l.icon)).size).toBe(4);
    for (const label of [...labels, OTHER_SOURCE]) {
      expect(label.text.length).toBeGreaterThan(0);
      expect(label.iconLabel.length).toBeGreaterThan(0);
    }
  });

  it('uses the confirmed tone and icon for no other category (and not for the neutral label)', () => {
    const others = [
      CATEGORY_LABELS.USER_PROVIDED,
      CATEGORY_LABELS.INFERRED,
      CATEGORY_LABELS.TEMPLATE_DERIVED,
      OTHER_SOURCE,
    ];
    for (const label of others) {
      expect(label.tone).not.toBe(CATEGORY_LABELS.CONFIRMED.tone);
      expect(label.icon).not.toBe(CATEGORY_LABELS.CONFIRMED.icon);
    }
  });

  it('renders each server category by its own label with no report', () => {
    expect(presentFact(fact({ category: 'USER_PROVIDED', status: 'REPORTED' })).label).toBe(
      CATEGORY_LABELS.USER_PROVIDED,
    );
    expect(
      presentFact(fact({ category: 'INFERRED', status: 'INFERRED', sourceType: 'AI_INFERRED' })),
    ).toMatchObject({ label: CATEGORY_LABELS.INFERRED, report: undefined });
    expect(
      presentFact(fact({ category: 'TEMPLATE_DERIVED', status: 'EXPECTED_TEMPLATE' })).label,
    ).toBe(CATEGORY_LABELS.TEMPLATE_DERIVED);
    for (const status of ['HUMAN_REVIEWED', 'TECHNICIAN_CONFIRMED'] as const) {
      expect(presentFact(fact({ category: 'CONFIRMED', status }))).toMatchObject({
        label: CATEGORY_LABELS.CONFIRMED,
        report: undefined,
      });
    }
  });

  it('never gives an inferred or template fact the confirmed treatment, whatever its status', () => {
    for (const category of ['USER_PROVIDED', 'INFERRED', 'TEMPLATE_DERIVED'] as const) {
      for (const status of Object.keys(STATUS_WORDS) as (keyof typeof STATUS_WORDS)[]) {
        const { label } = presentFact(fact({ category, status }));
        expect(label.tone).not.toBe('confirmed');
        expect(label.icon).not.toBe('check');
      }
    }
  });

  it('keeps the text "Confirmed" without the icon or style for a disputed or superseded confirmed fact, beside its badge, unreported', () => {
    const disputed = presentFact(
      fact({ category: 'CONFIRMED', status: 'DISPUTED', disputed: true }),
    );
    expect(disputed.label.text).toBe('Confirmed');
    expect(disputed.label.icon).not.toBe('check');
    expect(disputed.label.tone).toBe('neutral');
    expect(disputed.statusBadge).toBe('Disputed');
    expect(disputed.report).toBeUndefined();
    const superseded = presentFact(fact({ category: 'CONFIRMED', status: 'SUPERSEDED' }));
    expect(superseded.label.text).toBe('Confirmed');
    expect(superseded.label.icon).not.toBe('check');
    expect(superseded.statusBadge).toBe('Replaced by a newer entry');
    expect(superseded.report).toBeUndefined();
  });

  it('treats confirmed with a live non-confirming status as neutral "Other source" and reports a mismatch', () => {
    for (const status of ['REPORTED', 'INFERRED', 'EXPECTED_TEMPLATE'] as const) {
      const shown = presentFact(fact({ category: 'CONFIRMED', status }));
      expect(shown.label).toBe(OTHER_SOURCE);
      expect(shown.report).toBe('mismatch');
    }
  });

  it('renders an unknown category, status or source type as other and never as confirmed, and reports it', () => {
    const unknownCategory = presentFact({
      category: 'VERIFIED' as never,
      status: 'REPORTED',
      provenance: { source_type: 'USER_PROVIDED' },
    });
    expect(unknownCategory).toMatchObject({ label: OTHER_SOURCE, report: 'category' });
    const unknownStatus = presentFact(fact({ category: 'CONFIRMED', status: 'PENDING' as never }));
    expect(unknownStatus).toMatchObject({ label: OTHER_SOURCE, report: 'status' });
    expect(unknownStatus.statusText).toBe('Other status');
    const unknownSource = presentFact(fact({ sourceType: 'CARRIER_PIGEON' as never }));
    expect(unknownSource.report).toBe('source_type');
    expect(unknownSource.label).toBe(CATEGORY_LABELS.USER_PROVIDED);
    // inherited keys are not categories
    expect(
      presentFact({
        category: 'constructor' as never,
        status: 'REPORTED',
        provenance: { source_type: 'USER_PROVIDED' },
      }).label,
    ).toBe(OTHER_SOURCE);
  });
});
