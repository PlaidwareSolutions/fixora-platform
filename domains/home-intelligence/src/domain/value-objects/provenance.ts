/**
 * The provenance value types of a fact (FIX-HOME-001 decisions D1, D5 and D11; Data Architecture
 * section 8; Architecture Constitution section 8) and the fact lifecycle tables of FIX-HOME-003
 * (decisions D3, D4 and D8). Each closed set here equals a named `CHECK` of migrations `0008` and
 * `0014`, held equal by the provenance integration suite; `home.facts_guard()` mirrors the tables.
 * No code here interprets `confidence` against a threshold (FD-03).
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
 * (FIX-HOME-001 D5), and `REPORTED`, the status of a homeowner's statement (FIX-HOME-003 D3; the
 * specification text is open decision OD-HOME-003-02); `facts_status_check` and
 * `fact_provenance_status_check` of `0014`, in this order.
 */
export const FACT_STATUSES = Object.freeze([
  'EXPECTED_TEMPLATE',
  'INFERRED',
  'REPORTED',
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
 * `home.facts_guard()` refuse the pair. `USER_PROVIDED` is not here: its asserted status is
 * `REPORTED` (FIX-HOME-003 D3), and D5 rule 1 keeps its category whatever the status.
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
 * 9 x 7 pairs, so a fact's category never changes. Evaluated in order: (1) a `USER_PROVIDED`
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

// The fact lifecycle (FIX-HOME-003 D4 and D8) ----------------------------------------------------

const MACHINE_INITIAL: readonly FactStatus[] = Object.freeze(['INFERRED', 'EXPECTED_TEMPLATE']);

const INITIAL_STATUSES: Readonly<Record<SourceType, readonly FactStatus[]>> = Object.freeze({
  USER_PROVIDED: Object.freeze(['REPORTED']),
  DOCUMENT_EXTRACTED: MACHINE_INITIAL,
  BUILDER_TEMPLATE: Object.freeze(['EXPECTED_TEMPLATE']),
  MANUFACTURER_DATA: MACHINE_INITIAL,
  PARTNER_DATA: MACHINE_INITIAL,
  AI_INFERRED: MACHINE_INITIAL,
  HUMAN_REVIEWED: Object.freeze(['HUMAN_REVIEWED']),
  TECHNICIAN_CONFIRMED: Object.freeze(['TECHNICIAN_CONFIRMED']),
  SYSTEM_DERIVED: MACHINE_INITIAL,
} satisfies Record<SourceType, readonly FactStatus[]>);

/**
 * The statuses a source may assert when a fact is created (D4), the first being the usual one; the
 * fact's lifecycle status starts equal to it. `USER_PROVIDED` asserts `REPORTED` only, so a
 * homeowner's statement never reads as confirmed, inferred or template; `BUILDER_TEMPLATE`
 * `EXPECTED_TEMPLATE`; a document, a manufacturer, a partner, an AI or the platform `INFERRED` or
 * `EXPECTED_TEMPLATE`; a review or a technician its own confirmed status, and then only from a
 * `user` actor (`isConfirmationActorType`). `DISPUTED` and `SUPERSEDED` are never asserted.
 * `fact_provenance_initial_status_check` of `0014`.
 */
export function initialStatuses(sourceType: SourceType): readonly FactStatus[] {
  return INITIAL_STATUSES[sourceType];
}

/** True when a source may assert `status` at creation (D4). */
export function isInitialStatus(sourceType: SourceType, status: FactStatus): boolean {
  return initialStatuses(sourceType).includes(status);
}

/**
 * A confirming source is recorded only by a `user` actor: a confirmation is never attributed to a
 * `system` or `anonymous` actor (the requirement's Security/Privacy section; D4, D7);
 * `fact_provenance_confirmed_actor_check`.
 */
export function isConfirmationActorType(actorType: string): boolean {
  return actorType === 'user';
}

/** The statuses a stored fact can be in while it is current: every status but `SUPERSEDED` (D5). */
export function isCurrentStatus(status: FactStatus): boolean {
  return status !== 'SUPERSEDED';
}

/**
 * What a change of a stored fact's lifecycle status is (D4): `unchanged`; `dispute`, from any live
 * status to `DISPUTED`; `supersede`, from any status but `SUPERSEDED` to `SUPERSEDED`, always with a
 * successor in the same save; or `undefined` for every other pair of the 7 x 7 table, refused as
 * `HOME_FACT_TRANSITION_INVALID`. `SUPERSEDED` is final. The ladder of section 5 is a lineage of
 * superseding facts, each with its own provenance, never an in-place change (D4), so no move up the
 * ladder exists here. `home.facts_guard()` applies the same table.
 */
export type FactStatusChange = 'unchanged' | 'dispute' | 'supersede';

export function factStatusChange(from: FactStatus, to: FactStatus): FactStatusChange | undefined {
  if (from === to) return 'unchanged';
  if (from === 'SUPERSEDED') return undefined;
  if (to === 'SUPERSEDED') return 'supersede';
  if (to === 'DISPUTED') return 'dispute';
  return undefined;
}

/**
 * The confirmation rank of an asserted status (D7, D8): `HUMAN_REVIEWED` 1, `TECHNICIAN_CONFIRMED`
 * 2, every other status 0. A fact asserted at rank 1 or 2 is superseded only by a confirmation of
 * at least its rank (OD-HOME-003-03's safe default; `facts_supersession_precedence_check`); among
 * rank-0 sources no order is imposed.
 */
export type ConfirmationRank = 0 | 1 | 2;

export function confirmationRank(status: FactStatus): ConfirmationRank {
  if (status === 'TECHNICIAN_CONFIRMED') return 2;
  if (status === 'HUMAN_REVIEWED') return 1;
  return 0;
}

/**
 * True when a successor asserted as `successor` may supersede a fact asserted as `predecessor`
 * (D8): a confirmed predecessor needs a successor of at least its rank; anything else may be
 * superseded by any initial status. Whether an equal rank needs a corrected value is the
 * `confirmFact` operation's rule, not storage's.
 */
export function supersedesWithPrecedence(predecessor: FactStatus, successor: FactStatus): boolean {
  const rank = confirmationRank(predecessor);
  return rank === 0 || confirmationRank(successor) >= rank;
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
 * from, a builder template it was derived from, and (FIX-SVC-008 D-12; OD-W7-22 option A) the
 * Service Execution work order a technician-confirmed fact was recorded on. The set is closed; a later requirement adds a
 * kind, with its own record, by a migration that widens `fact_provenance_source_reference_check`.
 */
export const SOURCE_REFERENCE_KINDS = Object.freeze([
  'document',
  'template',
  'work_order',
] as const);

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
