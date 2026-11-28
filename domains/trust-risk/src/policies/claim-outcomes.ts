import { definePolicy } from '@fixora/platform-policy';

/**
 * The claim outcome list (FIX-RISK-009 decision D-3; OD-W6-16 open: "what remediation is possible"
 * and "who decides" are the founder's with counsel and the broker). The definition holds structure
 * only: **no outcome code is written here or anywhere in code.** The list is the value of a policy
 * version that the founder, counsel and the broker approve and the owner activates (create, validate,
 * two-person approval of ADR-0010 PE-19, activate), so a decided claim retains the exact version that
 * listed its outcome (invariant 1). With no active version, a version that names
 * `unresolved('OD-W6-16')`, an empty list or an entry outside the token grammar, there is no list and
 * `DecideClaim` refuses every request (`CLAIM_OUTCOMES_NOT_APPROVED`): fail closed, so no claim is
 * decided or closed and an open claim keeps holding the payout (the OD-W6-16 placeholder).
 *
 * An empty list is a deny, never "any outcome". An entry must be an upper-case token (the grammar the
 * `risk.claims.outcome_code` CHECK bounds), so a code can never carry free text into a record, an
 * audit row or an event.
 *
 * The context carries the kind of subject and nothing else: no identifier and no personal data
 * (PE-25).
 */
export const contextSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['subjectKind'],
  properties: {
    subjectKind: { type: 'string', enum: ['claim'] },
  },
};

/** The grammar of an outcome code: an opaque upper-case token, at most 64 characters. */
export const CLAIM_OUTCOME_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

/** The policy name `DecideClaim` reads. */
export const CLAIM_OUTCOMES_POLICY_NAME = 'trust-risk.claim-outcomes';

export const claimOutcomesPolicy = definePolicy({
  name: 'trust-risk.claim-outcomes',
  owner: 'trust-risk',
  description:
    'The closed list of outcome codes a staff member may decide a claim with, as the founder, counsel and the broker approve it. An empty list or an entry that is not an upper-case token is refused.',
  parameters: { outcomeCodes: 'string-list' },
  reasons: ['OUTCOME_LIST_PUBLISHED', 'OUTCOME_LIST_EMPTY', 'OUTCOME_LIST_INVALID'],
  evaluate: (_context, values) => {
    if (values.outcomeCodes.length === 0) {
      return { outcome: 'deny', reasons: ['OUTCOME_LIST_EMPTY'] };
    }
    if (!values.outcomeCodes.every((code) => CLAIM_OUTCOME_CODE.test(code))) {
      return { outcome: 'deny', reasons: ['OUTCOME_LIST_INVALID'] };
    }
    return { outcome: 'allow', reasons: ['OUTCOME_LIST_PUBLISHED'] };
  },
});
