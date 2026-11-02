import { IDENTITY_ROLE_SCOPE_NOT_ALLOWED } from '../errors/identity-errors.js';
import type { Refused } from '../state-machines/transition.js';
import { refusal } from '../state-machines/transition.js';
import { isUuid } from '../value-objects/identifiers.js';

/**
 * ADR-0012 R8 (FIX-ID-003 D3 (5), AC-09): an assignment grants nothing outside its scope id. A
 * `platform` scope takes no id, a `market` scope needs a uuid, and an `organization` scope is
 * refused while `OrganizationMembership` does not exist (Wave 3). Checked before the repository,
 * whose own shape check would otherwise answer with a `TypeError`.
 */
export function assertAssignableScope(scope: unknown): Refused | undefined {
  if (typeof scope === 'object' && scope !== null) {
    const value = scope as { readonly type?: unknown; readonly id?: unknown };
    if (value.type === 'platform' && value.id === undefined) return undefined;
    if (value.type === 'market' && isUuid(value.id)) return undefined;
  }
  return refusal(IDENTITY_ROLE_SCOPE_NOT_ALLOWED);
}
