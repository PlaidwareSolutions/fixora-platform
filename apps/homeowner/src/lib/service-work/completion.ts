import { serverHeldText } from '../text-bound';

/**
 * What the completion page reads of the technician's record (FIX-HO-014 D-4; OD-W7-09 placeholder
 * C: findings, parts and outcome as text, no evidence). Field allowlists over
 * `TechnicianFindingsResponse`, `InstalledPartsResponse` and `ServiceOutcomeViewResponse`: only the
 * words, the counts and the instants leave this module. No money field is read (W7-C10; FIX-TECH-021
 * hand-off H-5), no outcome code (no governed wording per code, OD-SVC-002-02) and no write
 * statement (the technician's). A body naming another work order, or any part this app cannot read
 * whole, makes the whole read unreadable; nothing is dropped silently.
 */

/** The contract's bound of a finding, a part description and an outcome summary (`MAX_TEXT_LENGTH`). */
export const MAX_RECORD_TEXT = 4000;
/** The contract's bound of a part's manufacturer, model number and serial number. */
export const MAX_PART_DETAIL = 200;
/** The one source a finding has (`FINDING_SOURCE_TYPES`): the technician confirmed it (invariant 1). */
export const TECHNICIAN_SOURCE = 'TECHNICIAN_CONFIRMED';

type Raw = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isRecord = (value: unknown): value is Raw =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (from: Raw, key: string): unknown => (Object.hasOwn(from, key) ? from[key] : undefined);
const isId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
const sameId = (a: unknown, b: string): boolean =>
  typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
const isInstant = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value));
const isOptionalId = (value: unknown): value is string | null => value === null || isId(value);

export interface FindingView {
  readonly id: string;
  readonly text: string;
  readonly observedAt: string;
}

export interface PartView {
  readonly id: string;
  readonly text: string;
  readonly manufacturer: string | null;
  readonly modelNumber: string | null;
  readonly serialNumber: string | null;
  readonly quantity: number;
  readonly installedAt: string;
}

export interface OutcomeView {
  /** The words a person recorded with the outcome, or null when none were. */
  readonly summary: string | null;
  readonly recordedAt: string;
}

/**
 * FIX-HO-014 H-6, H-8: what the outcome read states the reader may do now, and the version a command
 * sends back as `expected_version`. Only the server's booleans; the client holds no rule.
 */
export interface CompletionActions {
  /** The work order's version the read saw (`work_order_version`). */
  readonly version: number;
  /** `can_sign_off`: the creator's sign-off would be accepted now (false where no statement is served). */
  readonly canSignOff: boolean;
  /** `can_report_problem`: the creator's statement of a problem would be accepted now. */
  readonly canReport: boolean;
}

export interface CompletedWorkView {
  /** The findings nothing supersedes, in the server's order. */
  readonly findings: readonly FindingView[];
  /** The installed parts nothing supersedes, in the server's order. */
  readonly parts: readonly PartView[];
  /** The outcome nothing supersedes (the server's own choice), or null while none is recorded. */
  readonly outcome: OutcomeView | null;
  /** H-6, H-8: the server's statements of the sign-off and the statement of a problem. */
  readonly actions: CompletionActions;
}

export type CompletedWorkAnswer =
  | { readonly kind: 'completed'; readonly view: CompletedWorkView }
  | { readonly kind: 'unreadable' };

/** A text the server may hold as null (a part's details, an outcome's summary). */
function optionalText(value: unknown, max: number): string | null | undefined {
  if (value === null) return null;
  return serverHeldText(value, max);
}

/** The rows of `list` that no other row of it supersedes (a correction replaces what it names). */
function current<T extends { readonly id: string }>(
  rows: readonly (T & { readonly supersedes: string | null })[],
): T[] {
  const superseded = new Set(rows.map((row) => row.supersedes?.toLowerCase()));
  return rows.filter((row) => !superseded.has(row.id.toLowerCase()));
}

function findingsOf(raw: unknown, workOrderId: string): FindingView[] | undefined {
  if (!isRecord(raw) || !sameId(own(raw, 'work_order_id'), workOrderId)) return undefined;
  const list = own(raw, 'findings');
  if (!Array.isArray(list)) return undefined;
  const rows: (FindingView & { supersedes: string | null })[] = [];
  for (const item of list as unknown[]) {
    if (!isRecord(item) || !sameId(own(item, 'work_order_id'), workOrderId)) return undefined;
    const id = own(item, 'id');
    const text = serverHeldText(own(item, 'description'), MAX_RECORD_TEXT);
    const observedAt = own(item, 'observed_at');
    const supersedes = own(item, 'supersedes_finding_id');
    if (!isId(id) || text === undefined || !isInstant(observedAt)) return undefined;
    if (!isOptionalId(supersedes)) return undefined;
    // only a technician-confirmed finding is shown as the technician's record (invariant 1)
    if (own(item, 'source_type') !== TECHNICIAN_SOURCE) return undefined;
    rows.push({ id, text, observedAt, supersedes });
  }
  return current(rows).map(({ id, text, observedAt }) => Object.freeze({ id, text, observedAt }));
}

function partsOf(raw: unknown, workOrderId: string): PartView[] | undefined {
  if (!isRecord(raw) || !sameId(own(raw, 'work_order_id'), workOrderId)) return undefined;
  const list = own(raw, 'parts');
  if (!Array.isArray(list)) return undefined;
  const rows: (PartView & { supersedes: string | null })[] = [];
  for (const item of list as unknown[]) {
    if (!isRecord(item) || !sameId(own(item, 'work_order_id'), workOrderId)) return undefined;
    const id = own(item, 'id');
    const text = serverHeldText(own(item, 'description'), MAX_RECORD_TEXT);
    const manufacturer = optionalText(own(item, 'manufacturer'), MAX_PART_DETAIL);
    const modelNumber = optionalText(own(item, 'model_number'), MAX_PART_DETAIL);
    const serialNumber = optionalText(own(item, 'serial_number'), MAX_PART_DETAIL);
    const quantity = own(item, 'quantity');
    const installedAt = own(item, 'installed_at');
    const supersedes = own(item, 'supersedes_installed_part_id');
    if (!isId(id) || text === undefined || !isInstant(installedAt)) return undefined;
    if (manufacturer === undefined || modelNumber === undefined || serialNumber === undefined) {
      return undefined;
    }
    if (typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity < 1) {
      return undefined;
    }
    if (!isOptionalId(supersedes)) return undefined;
    rows.push({
      id,
      text,
      manufacturer,
      modelNumber,
      serialNumber,
      quantity,
      installedAt,
      supersedes,
    });
  }
  return current(rows).map((row) =>
    Object.freeze({
      id: row.id,
      text: row.text,
      manufacturer: row.manufacturer,
      modelNumber: row.modelNumber,
      serialNumber: row.serialNumber,
      quantity: row.quantity,
      installedAt: row.installedAt,
    }),
  );
}

function outcomeOf(raw: unknown, workOrderId: string): OutcomeView | null | undefined {
  if (!isRecord(raw) || !sameId(own(raw, 'work_order_id'), workOrderId)) return undefined;
  const outcome = own(raw, 'outcome');
  if (outcome === null) return null;
  if (!isRecord(outcome) || !sameId(own(outcome, 'work_order_id'), workOrderId)) return undefined;
  const summary = optionalText(own(outcome, 'summary'), MAX_RECORD_TEXT);
  const recordedAt = own(outcome, 'recorded_at');
  if (!isId(own(outcome, 'id')) || summary === undefined || !isInstant(recordedAt)) {
    return undefined;
  }
  return Object.freeze({ summary, recordedAt });
}

/** H-6, H-8: the outcome read's version and its two statements; anything else is unreadable. */
function actionsOf(raw: unknown, workOrderId: string): CompletionActions | undefined {
  if (!isRecord(raw) || !sameId(own(raw, 'work_order_id'), workOrderId)) return undefined;
  const version = own(raw, 'work_order_version');
  const canSignOff = own(raw, 'can_sign_off');
  const canReport = own(raw, 'can_report_problem');
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    return undefined;
  }
  if (typeof canSignOff !== 'boolean' || typeof canReport !== 'boolean') return undefined;
  return Object.freeze({ version, canSignOff, canReport });
}

/** The three reads of one completed work order as one allowlist. */
export function parseCompletedWork(
  findings: unknown,
  parts: unknown,
  outcome: unknown,
  workOrderId: string,
): CompletedWorkAnswer {
  const findingViews = findingsOf(findings, workOrderId);
  const partViews = partsOf(parts, workOrderId);
  const outcomeView = outcomeOf(outcome, workOrderId);
  const actions = actionsOf(outcome, workOrderId);
  if (
    findingViews === undefined ||
    partViews === undefined ||
    outcomeView === undefined ||
    actions === undefined
  ) {
    return { kind: 'unreadable' };
  }
  return {
    kind: 'completed',
    view: Object.freeze({
      findings: Object.freeze(findingViews),
      parts: Object.freeze(partViews),
      outcome: outcomeView,
      actions,
    }),
  };
}
