import { definePolicy } from '@fixora/platform-policy';

/**
 * The submit-time deterministic safety check of a diagnostic case (business plan section 8.3;
 * ADR-0010 PE-3; FIX-DIAG-002 decision D-8). Declared here because ADR-0010 asks the first caller
 * to declare its policy with its context schema; the definition holds structure only. Its single
 * parameter is supplied by a Trust & Risk policy version, and the version that would supply it does
 * not exist: hazards, thresholds and DIY rules are OD-W2-04, the founder's and counsel's, so no
 * hazard code, no number and no rule is written here. With **no active version** evaluation fails
 * closed (`POLICY_UNRESOLVED` with the basis `NO_ACTIVE_VERSION`) and the caller stores a `review`
 * check with no policy: the case is held for a person (amendments A-20, A-25). A version that
 * names `unresolved('OD-W2-04')` (a governed placeholder) or a resolution fault is a **fault**, not
 * the absence of a policy: it is `POLICY_UNRESOLVED` without that basis, the submit is refused with
 * the retryable `DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE`, and nothing is stored (FIX-DIAG-007 review
 * M1, N7). A placeholder version in an environment is an owner error: it should not be active. A
 * hazard list is added by a reviewed change to this definition once OD-W2-04 is answered.
 *
 * The context carries counts, a boolean and a version number: no intake answer, no media key and
 * no personal data (PE-25).
 */
export const contextSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['intakeAnswerCount', 'mediaAssetCount', 'audioPresent', 'propertyContextVersion'],
  properties: {
    intakeAnswerCount: { type: 'integer', minimum: 0, maximum: 1000 },
    mediaAssetCount: { type: 'integer', minimum: 0, maximum: 1000 },
    audioPresent: { type: 'boolean' },
    propertyContextVersion: { type: 'integer', minimum: 1 },
  },
};

export const safetyCheckPolicy = definePolicy({
  name: 'diagnosis.safety-check',
  owner: 'diagnosis-ai',
  description:
    'Submit-time deterministic safety check of a diagnostic case: whether the active version requires human review before any result reaches the customer.',
  parameters: { requireHumanReview: 'boolean' },
  reasons: ['HUMAN_REVIEW_REQUIRED_BY_VERSION', 'NO_REVIEW_REQUIRED_BY_VERSION'],
  evaluate: (_context, values) =>
    values.requireHumanReview
      ? { outcome: 'review', reasons: ['HUMAN_REVIEW_REQUIRED_BY_VERSION'] }
      : { outcome: 'allow', reasons: ['NO_REVIEW_REQUIRED_BY_VERSION'] },
});

/** The policy name the submit command evaluates. */
export const SAFETY_CHECK_POLICY_NAME = 'diagnosis.safety-check';
