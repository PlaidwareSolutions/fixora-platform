import type { PropertyStatus } from '../aggregates/property.js';

/**
 * The Property lifecycle (FIX-HOME-003 decisions D1, D2 and D11; Home Intelligence specification
 * section 5): `DRAFT -> ACTIVE -> ARCHIVED`, and `DRAFT -> ARCHIVED` for an abandoned onboarding
 * (D2; the specification text is open decision OD-HOME-003-01). A property is always created
 * `DRAFT`. The domain operations and `saveProperty` apply this one table; `home.properties_guard()`
 * of `0012` mirrors its status moves.
 */

/** The status every property is created with (D1). */
export const INITIAL_PROPERTY_STATUS = 'DRAFT' satisfies PropertyStatus;

/**
 * What a move from `from` to `to` is: `unchanged` (an ordinary save of a `DRAFT` or `ACTIVE`
 * property, no transition), `activate` (`DRAFT -> ACTIVE`, which needs an address, D1), `archive`
 * (`DRAFT` or `ACTIVE -> ARCHIVED`); or a refusal: `archived` for every pair from `ARCHIVED`, the
 * unchanged one included (invariant 7, `HOME_PROPERTY_ARCHIVED`), `invalid` for `ACTIVE -> DRAFT`
 * (`HOME_PROPERTY_TRANSITION_INVALID`).
 */
export type PropertyTransition =
  | { readonly ok: true; readonly kind: 'unchanged' | 'activate' | 'archive' }
  | { readonly ok: false; readonly refusal: 'archived' | 'invalid' };

const UNCHANGED: PropertyTransition = Object.freeze({ ok: true, kind: 'unchanged' });
const ACTIVATE: PropertyTransition = Object.freeze({ ok: true, kind: 'activate' });
const ARCHIVE: PropertyTransition = Object.freeze({ ok: true, kind: 'archive' });
const ARCHIVED: PropertyTransition = Object.freeze({ ok: false, refusal: 'archived' });
const INVALID: PropertyTransition = Object.freeze({ ok: false, refusal: 'invalid' });

export function propertyTransition(from: PropertyStatus, to: PropertyStatus): PropertyTransition {
  if (from === 'ARCHIVED') return ARCHIVED;
  if (to === 'ARCHIVED') return ARCHIVE;
  if (from === to) return UNCHANGED;
  return from === 'DRAFT' ? ACTIVATE : INVALID;
}
