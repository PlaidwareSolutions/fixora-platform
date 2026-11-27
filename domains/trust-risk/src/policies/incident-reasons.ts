import { definePolicy } from '@fixora/platform-policy';

/**
 * The incident reason list (FIX-RISK-007 decisions D-2 and D-3; OD-W5-14, founder round 17: only
 * staff open an incident, "from a closed reason list the founder and counsel approve before use").
 * The definition holds structure only: **no reason code is written here or anywhere in code.** The
 * list is the value of a policy version that the founder and counsel approve and the owner activates
 * (create, validate, two-person approval of ADR-0010 PE-19, activate), so an incident retains the
 * exact version that listed its reason (invariant 1). With no active version, a version that names
 * `unresolved('OD-W5-14')`, an empty list or an entry outside the token grammar, there is no list and
 * `OpenIncident` refuses every request (`INCIDENT_REASONS_NOT_APPROVED`): fail closed.
 *
 * An empty list is a deny, never "any reason": it is also what a mistaken version looks like. An
 * entry must be an upper-case token (the grammar the `risk.incidents.reason_code` CHECK bounds), so a
 * code can never carry a name, a sentence or other free text into a record, an audit row or an event.
 *
 * The context carries the kind of subject and nothing else: no identifier and no personal data
 * (PE-25).
 */
export const contextSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['subjectKind'],
  properties: {
    subjectKind: { type: 'string', enum: ['incident'] },
  },
};

/** The grammar of a reason code: an opaque upper-case token, at most 64 characters. */
export const INCIDENT_REASON_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

/** The policy name `OpenIncident` reads. */
export const INCIDENT_REASONS_POLICY_NAME = 'trust-risk.incident-reasons';

export const incidentReasonsPolicy = definePolicy({
  name: 'trust-risk.incident-reasons',
  owner: 'trust-risk',
  description:
    'The closed list of reason codes a staff member may open an incident with, as the founder and counsel approve it. An empty list or an entry that is not an upper-case token is refused.',
  parameters: { reasonCodes: 'string-list' },
  reasons: ['REASON_LIST_PUBLISHED', 'REASON_LIST_EMPTY', 'REASON_LIST_INVALID'],
  evaluate: (_context, values) => {
    if (values.reasonCodes.length === 0) {
      return { outcome: 'deny', reasons: ['REASON_LIST_EMPTY'] };
    }
    if (!values.reasonCodes.every((code) => INCIDENT_REASON_CODE.test(code))) {
      return { outcome: 'deny', reasons: ['REASON_LIST_INVALID'] };
    }
    return { outcome: 'allow', reasons: ['REASON_LIST_PUBLISHED'] };
  },
});
