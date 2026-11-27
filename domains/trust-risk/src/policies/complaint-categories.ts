import { definePolicy } from '@fixora/platform-policy';

/**
 * The complaint category list (FIX-RISK-008 decisions D-3 and D-4; OD-W6-15, open: "Categories,
 * severities and who may open a complaint are OD-W6-15; none is invented here"; its recommendation is
 * a closed list the founder and counsel approve). The definition holds structure only: **no category
 * code is written here or anywhere in code.** The list is the value of a policy version that the
 * founder and counsel approve and the owner activates (create, validate, two-person approval of
 * ADR-0010 PE-19, activate), so a complaint retains the exact version that listed its category
 * (invariant 1). With no active version, a version that names a governed placeholder, an empty list
 * or an entry outside the token grammar, there is no list and `OpenComplaint` refuses every request
 * (`COMPLAINT_CATEGORIES_NOT_APPROVED`): fail closed.
 *
 * An empty list is a deny, never "any category". An entry must be an upper-case token (the grammar
 * the `risk.complaints.category_code` CHECK bounds), so a code can never carry a name, a sentence or
 * other free text into a record, an audit row or an event. Not shared with the incident reason list
 * (FIX-RISK-007 hand-off H-3).
 *
 * The context carries the kind of subject and nothing else: no identifier and no personal data
 * (PE-25).
 */
export const contextSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['subjectKind'],
  properties: {
    subjectKind: { type: 'string', enum: ['complaint'] },
  },
};

/** The grammar of a category code: an opaque upper-case token, at most 64 characters. */
export const COMPLAINT_CATEGORY_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

/** The policy name `OpenComplaint` reads. */
export const COMPLAINT_CATEGORIES_POLICY_NAME = 'trust-risk.complaint-categories';

export const complaintCategoriesPolicy = definePolicy({
  name: 'trust-risk.complaint-categories',
  owner: 'trust-risk',
  description:
    'The closed list of category codes a staff member may open a complaint with, as the founder and counsel approve it. An empty list or an entry that is not an upper-case token is refused.',
  parameters: { categoryCodes: 'string-list' },
  reasons: ['CATEGORY_LIST_PUBLISHED', 'CATEGORY_LIST_EMPTY', 'CATEGORY_LIST_INVALID'],
  evaluate: (_context, values) => {
    if (values.categoryCodes.length === 0) {
      return { outcome: 'deny', reasons: ['CATEGORY_LIST_EMPTY'] };
    }
    if (!values.categoryCodes.every((code) => COMPLAINT_CATEGORY_CODE.test(code))) {
      return { outcome: 'deny', reasons: ['CATEGORY_LIST_INVALID'] };
    }
    return { outcome: 'allow', reasons: ['CATEGORY_LIST_PUBLISHED'] };
  },
});
