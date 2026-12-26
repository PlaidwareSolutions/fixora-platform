import type { EquipmentResponse, FactResponse } from '@fixora/api-client';

import { EQUIPMENT_LABELS, SYSTEM_LABELS } from '../onboarding-property/equipment';
import { type FactPresentation, presentFact, sourceTypeText } from './provenance';
import { formatInstant } from './time';

/** Fact detail and history view models (FIX-HO-003 D4): the server's data in plain words. */

const ATTRIBUTE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  category: 'Category',
  'identifier.model': 'Model',
  'identifier.serial': 'Serial number',
});

export function attributeLabel(attribute: string): string {
  const known = Object.prototype.hasOwnProperty.call(ATTRIBUTE_LABELS, attribute)
    ? ATTRIBUTE_LABELS[attribute]
    : undefined;
  if (known !== undefined) return known;
  const words = attribute.replace(/[._-]+/g, ' ').trim();
  return words.length === 0 ? 'Detail' : words.charAt(0).toUpperCase() + words.slice(1);
}

/** The name of a kind of system or equipment; a kind this app has no name for is shown in plain words. */
export function categoryLabel(key: string): string {
  const known: Readonly<Record<string, string>> = { ...SYSTEM_LABELS, ...EQUIPMENT_LABELS };
  return Object.prototype.hasOwnProperty.call(known, key)
    ? (known[key] ?? attributeLabel(key))
    : attributeLabel(key);
}

export function confidenceText(confidence: number | null): string {
  if (confidence === null || !Number.isFinite(confidence)) return 'Not stated';
  return `${String(Math.round(confidence * 100))} %`;
}

export function factValueText(
  fact: Pick<FactResponse, 'attribute' | 'value' | 'subject' | 'status'>,
  equipment: readonly EquipmentResponse[],
): string {
  if (fact.value !== null) {
    return fact.attribute === 'category' ? categoryLabel(String(fact.value)) : String(fact.value);
  }
  // FIX-VS-008: the item carries only its current identifier. A replaced fact's own number is not in
  // the answer, and showing the current one would put it beside the source that never stated it
  if (fact.status === 'SUPERSEDED') return 'Not stated';
  // an identifier fact carries no value; the item's own current identifier is the value
  const id = fact.subject.equipment_id;
  const item =
    id === null ? undefined : equipment.find((candidate) => candidate.equipment_id === id);
  if (item !== undefined) {
    if (fact.attribute === 'identifier.model' && item.identifiers.model !== null) {
      return item.identifiers.model;
    }
    if (fact.attribute === 'identifier.serial' && item.identifiers.serial !== null) {
      return item.identifiers.serial;
    }
  }
  return 'Not stated';
}

export interface FactDetailView {
  readonly factId: string;
  readonly attribute: string;
  readonly value: string;
  readonly presentation: FactPresentation;
  readonly sourceType: string;
  readonly observedAt: string;
  readonly recordedAt: string;
  readonly confidence: string;
  /** "Disputed on <time>" for a disputed fact. */
  readonly disputedOn: string | undefined;
  readonly superseded: boolean;
}

export function factDetail(
  fact: FactResponse,
  timeZone: string | null,
  equipment: readonly EquipmentResponse[],
): FactDetailView {
  return {
    factId: fact.fact_id,
    attribute: attributeLabel(fact.attribute),
    value: factValueText(fact, equipment),
    presentation: presentFact(fact),
    sourceType: sourceTypeText(fact.provenance.source_type),
    observedAt: formatInstant(fact.provenance.observed_at, timeZone),
    recordedAt: formatInstant(fact.provenance.recorded_at, timeZone),
    confidence: confidenceText(fact.provenance.confidence),
    disputedOn:
      fact.dispute === null
        ? undefined
        : `Disputed on ${formatInstant(fact.dispute.disputed_at, timeZone)}`,
    superseded: fact.status === 'SUPERSEDED',
  };
}

/** The history exactly as the server returned it, in recording order; nothing is removed. */
export function historyView(
  facts: readonly FactResponse[],
  timeZone: string | null,
  equipment: readonly EquipmentResponse[],
): readonly FactDetailView[] {
  return facts.map((fact) => factDetail(fact, timeZone, equipment));
}
