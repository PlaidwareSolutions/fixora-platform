/**
 * The provenance value types of a fact (FIX-HOME-001 decisions D1, D5 and D11; Data Architecture
 * section 8; Architecture Constitution section 8). Each closed set here equals a named `CHECK` of
 * migration `0008`, held equal by the unit suite. No code here interprets `confidence` against a
 * threshold (FD-03).
 */

/** Architecture Constitution section 8, in its order; `fact_provenance_source_type_check`. */
export const SOURCE_TYPES = Object.freeze([
  'USER_PROVIDED',
  'DOCUMENT_EXTRACTED',
  'BUILDER_TEMPLATE',
  'MANUFACTURER_DATA',
  'PARTNER_DATA',
  'AI_INFERRED',
  'HUMAN_REVIEWED',
  'TECHNICIAN_CONFIRMED',
  'SYSTEM_DERIVED',
] as const);

export type SourceType = (typeof SOURCE_TYPES)[number];

export function isSourceType(value: unknown): value is SourceType {
  return typeof value === 'string' && (SOURCE_TYPES as readonly string[]).includes(value);
}

/**
 * Home Intelligence specification section 5, with `EXPECTED/TEMPLATE` spelled without the slash
 * (D5); `facts_status_check` and `fact_provenance_status_check`.
 */
export const FACT_STATUSES = Object.freeze([
  'EXPECTED_TEMPLATE',
  'INFERRED',
  'HUMAN_REVIEWED',
  'TECHNICIAN_CONFIRMED',
  'DISPUTED',
  'SUPERSEDED',
] as const);

export type FactStatus = (typeof FACT_STATUSES)[number];

export function isFactStatus(value: unknown): value is FactStatus {
  return typeof value === 'string' && (FACT_STATUSES as readonly string[]).includes(value);
}

/** The statuses that present a fact as confirmed truth. */
export const CONFIRMED_STATUSES: readonly FactStatus[] = Object.freeze([
  'HUMAN_REVIEWED',
  'TECHNICIAN_CONFIRMED',
]);

/** The sources that confirm: a person reviewed or a technician confirmed (D5 rule 2). */
export const CONFIRMING_SOURCES: readonly SourceType[] = Object.freeze([
  'HUMAN_REVIEWED',
  'TECHNICIAN_CONFIRMED',
]);

/**
 * Machine and third-party sources, which never assert a confirmed status (Constitution section 8:
 * inference never silently becomes confirmed truth); `fact_provenance_confirmed_source_check` and
 * `home.facts_guard()` refuse the pair. `USER_PROVIDED` is not here: FIX-HOME-003 chooses its
 * initial status, and D5 rule 1 keeps its category whatever the status.
 */
export const NON_CONFIRMING_SOURCES: readonly SourceType[] = Object.freeze([
  'AI_INFERRED',
  'DOCUMENT_EXTRACTED',
  'BUILDER_TEMPLATE',
  'MANUFACTURER_DATA',
  'PARTNER_DATA',
  'SYSTEM_DERIVED',
]);

/** True when storage refuses the pair: a confirmed status from a machine or third-party source. */
export function isRefusedConfirmation(sourceType: SourceType, status: FactStatus): boolean {
  return CONFIRMED_STATUSES.includes(status) && NON_CONFIRMING_SOURCES.includes(sourceType);
}

/** The four categories of the Revised Roadmap Phase C exit gate (D5). */
export const FACT_CATEGORIES = Object.freeze([
  'USER_PROVIDED',
  'CONFIRMED',
  'TEMPLATE_DERIVED',
  'INFERRED',
] as const);

export type FactCategory = (typeof FACT_CATEGORIES)[number];

/**
 * The category of a fact (D5): a pure function of its immutable provenance row, total over the
 * 9 x 6 pairs, so a fact's category never changes. Evaluated in order: (1) a `USER_PROVIDED`
 * source is user-provided whatever the status, so a homeowner's statement never reads as
 * confirmed; (2) a confirming source is confirmed (source-led, so it fails closed); (3) a
 * `BUILDER_TEMPLATE` source or an `EXPECTED_TEMPLATE` status is template-derived; (4) anything else
 * is inferred. `DISPUTED` and `SUPERSEDED` are read from the fact's current status beside it.
 */
export function factCategory(sourceType: SourceType, status: FactStatus): FactCategory {
  if (sourceType === 'USER_PROVIDED') return 'USER_PROVIDED';
  if (CONFIRMING_SOURCES.includes(sourceType)) return 'CONFIRMED';
  if (sourceType === 'BUILDER_TEMPLATE' || status === 'EXPECTED_TEMPLATE')
    return 'TEMPLATE_DERIVED';
  return 'INFERRED';
}

/**
 * Confidence as the source supplies it, on the 0..1 scale (D11): a finite number from 0 to 1, or
 * `null` when the source gives none. A source on another scale is normalised by its adapter. Stored
 * as unconstrained `numeric`, so nothing is rounded; no threshold reads it here (FD-03).
 */
export function isConfidence(value: unknown): value is number | null {
  return (
    value === null ||
    (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1)
  );
}

/**
 * The internal record kinds a source reference may name (D11): a document a fact was extracted
 * from and a builder template it was derived from. The set is closed; a later requirement adds a
 * kind, with its own record, by a migration that widens `fact_provenance_source_reference_check`.
 */
export const SOURCE_REFERENCE_KINDS = Object.freeze(['document', 'template'] as const);

export type SourceReferenceKind = (typeof SOURCE_REFERENCE_KINDS)[number];

/**
 * A source reference is `<kind>:<uuid>`: a kind of the closed set and one lowercase canonical uuid
 * (D11). Provenance is never updated or deleted (D2), so the grammar admits no free text and no
 * external identifier: a phone number, e-mail address, provider subject or name cannot be stored
 * (requirement invariant 6, FD-14 statement 3). The source of
 * `fact_provenance_source_reference_check`, held equal by the provenance integration suite.
 */
export const SOURCE_REFERENCE = new RegExp(
  `^(${SOURCE_REFERENCE_KINDS.join('|')}):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`,
);

export function isSourceReference(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && SOURCE_REFERENCE.test(value));
}
