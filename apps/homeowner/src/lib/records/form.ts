import type { RecordMaintenanceRequest, RecordWarrantyRequest } from '@fixora/api-client';

import { RECORD_WORDS } from './words';

/**
 * The add and correct forms (FIX-HO-016 plan D-9): local validation against the limits the server
 * states (contract `RecordWarrantyRequest`, `RecordMaintenanceRequest`; Home Intelligence
 * `isPlainText`, `isMaintenanceDescription`, `isCalendarDate`), so nothing the server would refuse
 * for its shape is sent. The bounds are the server's (200 and 4000, counted as the server counts:
 * UTF-16 code units, `value.length`). The text is never trimmed or altered: the entry is stored as
 * typed. Whether the entry is accepted is still the server's answer.
 */

/** The server-stated bounds (contract `maxLength`; FIX-HOME-009 D-2, D-3). */
export const PROVIDER_NAME_MAX = 200;
export const DESCRIPTION_MAX = 4000;

export type SubjectChoice =
  | { readonly type: 'property'; readonly id: null }
  | { readonly type: 'system' | 'equipment'; readonly id: string };

export const HOME_SUBJECT: SubjectChoice = Object.freeze({ type: 'property', id: null });

export interface WarrantyDraft {
  readonly kind: 'warranty';
  readonly subject: SubjectChoice;
  readonly providerName: string;
  /** '' is "not entered". */
  readonly startDate: string;
  readonly endDate: string;
}

export interface MaintenanceDraft {
  readonly kind: 'maintenance';
  readonly subject: SubjectChoice;
  readonly performedOn: string;
  readonly description: string;
}

export type Draft = WarrantyDraft | MaintenanceDraft;

export type FieldName = 'providerName' | 'startDate' | 'endDate' | 'performedOn' | 'description';
export type FieldErrors = Readonly<Partial<Record<FieldName, string>>>;

/** A C0 or C1 control character (the server's `\p{Cc}`). */
const CONTROL = /\p{Cc}/u;
/** A control character other than a line feed (the server's description rule, review m-3). */
const CONTROL_EXCEPT_LINE_FEED = /[^\P{Cc}\n]/u;
const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The server's `isCalendarDate`: `YYYY-MM-DD` that exists, from year 0001. */
export function isCalendarDate(value: string): boolean {
  const match = CALENDAR_DATE.exec(value);
  if (match === null) return false;
  const [, y, m, d] = match;
  const year = Number(y);
  const month = Number(m);
  const day = Number(d);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
  return day <= days;
}

function textError(
  value: string,
  max: number,
  tooLong: string,
  control: RegExp,
  controlWords: string,
): string | undefined {
  if (value.length === 0) return RECORD_WORDS.errorRequired;
  if (!/\S/.test(value)) return RECORD_WORDS.errorBlank;
  if (value.length > max) return tooLong;
  if (!value.isWellFormed()) return RECORD_WORDS.errorMalformed;
  if (control.test(value)) return controlWords;
  return undefined;
}

function dateError(value: string, required: boolean): string | undefined {
  if (value === '') return required ? RECORD_WORDS.errorRequired : undefined;
  return isCalendarDate(value) ? undefined : RECORD_WORDS.errorDate;
}

/** The fields the server would refuse for their shape, each with its message; empty when none. */
export function validateDraft(draft: Draft): FieldErrors {
  const errors: Partial<Record<FieldName, string>> = {};
  if (draft.kind === 'warranty') {
    const name = textError(
      draft.providerName,
      PROVIDER_NAME_MAX,
      RECORD_WORDS.errorProviderTooLong,
      CONTROL,
      RECORD_WORDS.errorProviderLine,
    );
    if (name !== undefined) errors.providerName = name;
    const start = dateError(draft.startDate, false);
    if (start !== undefined) errors.startDate = start;
    const end = dateError(draft.endDate, false);
    if (end !== undefined) errors.endDate = end;
    // the contract states an end before the start is refused; ISO dates compare as strings
    if (
      start === undefined &&
      end === undefined &&
      draft.startDate !== '' &&
      draft.endDate !== '' &&
      draft.endDate < draft.startDate
    ) {
      errors.endDate = RECORD_WORDS.errorEndBeforeStart;
    }
  } else {
    const performed = dateError(draft.performedOn, true);
    if (performed !== undefined) errors.performedOn = performed;
    const description = textError(
      draft.description,
      DESCRIPTION_MAX,
      RECORD_WORDS.errorDescriptionTooLong,
      CONTROL_EXCEPT_LINE_FEED,
      RECORD_WORDS.errorDescriptionControl,
    );
    if (description !== undefined) errors.description = description;
  }
  return Object.freeze(errors);
}

export const hasErrors = (errors: FieldErrors): boolean => Object.keys(errors).length > 0;

const subjectBody = (subject: SubjectChoice) =>
  Object.freeze({ type: subject.type, id: subject.id });

/** The request body of a warranty draft, exactly as entered (a missing date is `null`). */
export function warrantyBody(draft: WarrantyDraft): RecordWarrantyRequest {
  return Object.freeze({
    subject: subjectBody(draft.subject),
    provider_name: draft.providerName,
    start_date: draft.startDate === '' ? null : draft.startDate,
    end_date: draft.endDate === '' ? null : draft.endDate,
  });
}

export function maintenanceBody(draft: MaintenanceDraft): RecordMaintenanceRequest {
  return Object.freeze({
    subject: subjectBody(draft.subject),
    performed_on: draft.performedOn,
    description: draft.description,
  });
}

export const draftBody = (draft: Draft): RecordWarrantyRequest | RecordMaintenanceRequest =>
  draft.kind === 'warranty' ? warrantyBody(draft) : maintenanceBody(draft);

export const emptyWarrantyDraft = (subject: SubjectChoice): WarrantyDraft =>
  Object.freeze({ kind: 'warranty', subject, providerName: '', startDate: '', endDate: '' });

export const emptyMaintenanceDraft = (subject: SubjectChoice): MaintenanceDraft =>
  Object.freeze({ kind: 'maintenance', subject, performedOn: '', description: '' });

/** The subject as a form value (`property`, `system:<id>`, `equipment:<id>`), and back. */
export const subjectValue = (subject: SubjectChoice): string =>
  subject.type === 'property' ? 'property' : `${subject.type}:${subject.id}`;

export function subjectFromValue(value: string): SubjectChoice | undefined {
  if (value === 'property') return HOME_SUBJECT;
  const match = /^(system|equipment):([0-9a-f-]{36})$/.exec(value);
  if (match === null) return undefined;
  return Object.freeze({ type: match[1] as 'system' | 'equipment', id: match[2] ?? '' });
}

/** The fields in the order the form shows them (review m-2: focus goes to the first refused one). */
const FIELD_ORDER: readonly FieldName[] = [
  'providerName',
  'startDate',
  'endDate',
  'performedOn',
  'description',
];

export function firstInvalidField(errors: FieldErrors): FieldName | undefined {
  return FIELD_ORDER.find((field) => errors[field] !== undefined);
}
