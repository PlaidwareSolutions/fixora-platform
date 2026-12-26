import type { ApiFailure, CommandOutcome, EquipmentLabelReadResponse } from '@fixora/api-client';

/**
 * What one label read means for the screen (FIX-HO-023, plan section 3). Pure. A read is a suggestion:
 * nothing here saves a value, and every ending leaves the typed fields as they were.
 */
export interface Suggestion {
  readonly value: string;
  /** The reader was not certain of every character: the person is told to look twice. */
  readonly unsure: boolean;
}

/** Why there is nothing to suggest. Each has its own words in the panel. */
export type LabelProblem =
  | 'unreadable'
  /** The label was read, but shows neither number: often the wrong label or another picture. */
  | 'no_numbers'
  | 'refused_picture'
  | 'offline'
  | 'too_many'
  | 'failed';

export type LabelOutcome =
  | {
      readonly kind: 'read';
      readonly model: Suggestion | null;
      readonly serial: Suggestion | null;
    }
  | {
      readonly kind: 'problem';
      readonly problem: LabelProblem;
      readonly retryAfterMs?: number | undefined;
    }
  /** The consent was withdrawn since the page asked. */
  | { readonly kind: 'consent' }
  | { readonly kind: 'not_available' }
  /** The person pressed Cancel or left: nothing is shown. */
  | { readonly kind: 'cancelled' };

const suggestion = (field: EquipmentLabelReadResponse['model']): Suggestion | null =>
  field === null ? null : { value: field.value, unsure: field.confidence !== 'CLEAR' };

const problem = (name: LabelProblem, retryAfterMs?: number): LabelOutcome => ({
  kind: 'problem',
  problem: name,
  ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
});

const waitOf = (failure: ApiFailure): number | undefined =>
  failure.kind === 'api' ? failure.retryAfterMs : undefined;

export function labelOutcome(outcome: CommandOutcome<EquipmentLabelReadResponse>): LabelOutcome {
  if (outcome.ok) {
    if (outcome.data.outcome !== 'READ') return problem('unreadable');
    const model = suggestion(outcome.data.model);
    const serial = suggestion(outcome.data.serial_number);
    return model === null && serial === null
      ? problem('no_numbers')
      : { kind: 'read', model, serial };
  }
  const { failure, state } = outcome;
  switch (failure.kind === 'api' ? failure.code : undefined) {
    case 'DIAGNOSIS_LABEL_READING_NOT_AVAILABLE':
      return { kind: 'not_available' };
    case 'DIAGNOSIS_MEDIA_CONSENT_REQUIRED':
      return { kind: 'consent' };
    case 'DIAGNOSIS_LABEL_PHOTO_REFUSED':
    case 'API_BODY_TOO_LARGE':
      return problem('refused_picture');
    default:
  }
  if (state === 'aborted') return { kind: 'cancelled' };
  if (state === 'offline') return problem('offline');
  if (state === 'rate_limited') return problem('too_many', waitOf(failure));
  return problem('failed');
}
