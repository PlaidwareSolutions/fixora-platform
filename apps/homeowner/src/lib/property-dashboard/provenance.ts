import type { FactResponse } from '@fixora/api-client';

/**
 * Provenance labels (FIX-HO-003 D3; Constitution section 8). The label comes from the server's
 * `category`; the client maps no source type to a category and never upgrades one. The only client
 * rule beyond showing it is fail-closed: the confirmed label, icon and style are used only when the
 * category is CONFIRMED and the status is a confirming one; anything else can lose that treatment,
 * never gain it.
 */

export type Category = FactResponse['category'];
export type Status = FactResponse['status'];
export type SourceType = FactResponse['provenance']['source_type'];

export type IconName = 'person' | 'sparkle' | 'template' | 'check' | 'question';
export type Tone = 'provided' | 'inferred' | 'template' | 'confirmed' | 'neutral';

export interface ProvenanceLabel {
  readonly text: string;
  readonly icon: IconName;
  /** The accessible name of the icon (never decoration only). */
  readonly iconLabel: string;
  readonly tone: Tone;
}

export const CATEGORY_LABELS: Readonly<Record<Category, ProvenanceLabel>> = Object.freeze({
  USER_PROVIDED: {
    text: 'Provided by you',
    icon: 'person',
    iconLabel: 'Provided by you icon',
    tone: 'provided',
  },
  INFERRED: {
    text: 'Inferred by Fixora, not confirmed',
    icon: 'sparkle',
    iconLabel: 'Inferred, not confirmed icon',
    tone: 'inferred',
  },
  TEMPLATE_DERIVED: {
    text: 'From a standard template, not confirmed',
    icon: 'template',
    iconLabel: 'Standard template, not confirmed icon',
    tone: 'template',
  },
  CONFIRMED: {
    text: 'Confirmed',
    icon: 'check',
    iconLabel: 'Confirmed icon',
    tone: 'confirmed',
  },
});

/** Shown for any value the table does not know; never the confirmed treatment. */
export const OTHER_SOURCE: ProvenanceLabel = Object.freeze({
  text: 'Other source',
  icon: 'question',
  iconLabel: 'Other source icon',
  tone: 'neutral',
});

export const STATUS_WORDS: Readonly<Record<Status, string>> = Object.freeze({
  EXPECTED_TEMPLATE: 'Expected from a template',
  INFERRED: 'Inferred',
  REPORTED: 'Reported',
  HUMAN_REVIEWED: 'Reviewed by a person',
  TECHNICIAN_CONFIRMED: 'Confirmed by a technician',
  DISPUTED: 'Disputed',
  SUPERSEDED: 'Replaced by a newer entry',
});

export const SOURCE_TYPE_LABELS: Readonly<Record<SourceType, string>> = Object.freeze({
  USER_PROVIDED: 'Provided by you',
  DOCUMENT_EXTRACTED: 'Read from a record',
  BUILDER_TEMPLATE: 'Builder template',
  MANUFACTURER_DATA: 'Manufacturer data',
  PARTNER_DATA: 'Partner data',
  AI_INFERRED: 'Inferred by Fixora',
  HUMAN_REVIEWED: 'Reviewed by a person',
  TECHNICIAN_CONFIRMED: 'Confirmed by a technician',
  SYSTEM_DERIVED: 'Derived by Fixora',
});

const CONFIRMING: ReadonlySet<string> = new Set(['HUMAN_REVIEWED', 'TECHNICIAN_CONFIRMED']);
const WITHDRAWN: ReadonlySet<string> = new Set(['DISPUTED', 'SUPERSEDED']);

export type ReportToken = 'category' | 'status' | 'source_type' | 'mismatch';

export interface FactPresentation {
  readonly label: ProvenanceLabel;
  /** The status badge text, shown prominently for a disputed or superseded fact. */
  readonly statusBadge: string | undefined;
  /** The plain status words of the detail view; "Other status" when the status is unknown. */
  readonly statusText: string;
  /** Set when the data is outside the contract or contradicts itself: report it, once. */
  readonly report: ReportToken | undefined;
}

function own<T>(table: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
}

export function sourceTypeText(sourceType: string): string {
  return own(SOURCE_TYPE_LABELS, sourceType) ?? 'Other source';
}

/** Same words as CONFIRMED but neither the confirmed icon nor its style. */
function confirmedTextOnly(): ProvenanceLabel {
  return {
    text: CATEGORY_LABELS.CONFIRMED.text,
    icon: 'question',
    iconLabel: 'Not currently confirmed icon',
    tone: 'neutral',
  };
}

/** The presentation of one fact: the server's category, downgraded fail-closed, never upgraded. */
export function presentFact(
  fact: Pick<FactResponse, 'category' | 'status'> & {
    readonly provenance: Pick<FactResponse['provenance'], 'source_type'>;
  },
): FactPresentation {
  const category = own(CATEGORY_LABELS, fact.category);
  const statusKnown = own(STATUS_WORDS, fact.status) !== undefined;
  const statusText = own(STATUS_WORDS, fact.status) ?? 'Other status';
  const statusBadge =
    fact.status === 'DISPUTED' || fact.status === 'SUPERSEDED' ? statusText : undefined;
  const sourceUnknown = own(SOURCE_TYPE_LABELS, fact.provenance.source_type) === undefined;

  let label: ProvenanceLabel;
  let report: ReportToken | undefined;
  if (category === undefined) {
    label = OTHER_SOURCE;
    report = 'category';
  } else if (fact.category !== 'CONFIRMED') {
    label = category;
    report = statusKnown ? undefined : 'status';
  } else if (!statusKnown) {
    label = OTHER_SOURCE;
    report = 'status';
  } else if (CONFIRMING.has(fact.status)) {
    label = category;
  } else if (WITHDRAWN.has(fact.status)) {
    // normal: a confirmed fact later disputed or replaced keeps its category text beside the badge
    label = confirmedTextOnly();
  } else {
    // CONFIRMED with a live non-confirming status contradicts itself
    label = OTHER_SOURCE;
    report = 'mismatch';
  }
  if (sourceUnknown && report === undefined) report = 'source_type';
  return { label, statusBadge, statusText, report };
}
