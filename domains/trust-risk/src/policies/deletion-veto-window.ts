import { definePolicy } from '@fixora/platform-policy';

/**
 * The deletion veto window (ADR-0017; founder decision round 13, 2026-11-10; FIX-DIAG-008): how long
 * a deletion intent of a deleting domain waits for Trust & Risk to record a veto or a clearance
 * before it may be hard-deleted. The definition holds structure only: the length is a parameter of
 * a policy version (the initial version is the founder's 24 hours, activated by the owner), never
 * a constant of code. With no active version, a version that names a governed placeholder or a value
 * that is not a positive whole number of hours, the window cannot be read and every deletion intent
 * stays where it is (fail closed).
 *
 * The context carries the kind of subject and nothing else (PE-25).
 */
export const contextSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['subjectKind'],
  properties: {
    subjectKind: { type: 'string', enum: ['deletion-intent'] },
  },
};

/** The policy name the veto-window read resolves. */
export const DELETION_VETO_WINDOW_POLICY_NAME = 'trust-risk.deletion-veto-window';

export const deletionVetoWindowPolicy = definePolicy({
  name: 'trust-risk.deletion-veto-window',
  owner: 'trust-risk',
  description:
    'The length, in whole hours, of the veto window of a deletion intent: how long Trust & Risk may veto before the owning domain hard-deletes. A value below one hour is refused.',
  parameters: { vetoWindowHours: 'integer' },
  reasons: ['VETO_WINDOW_PUBLISHED', 'VETO_WINDOW_INVALID'],
  evaluate: (_context, values) =>
    values.vetoWindowHours >= 1
      ? { outcome: 'allow', reasons: ['VETO_WINDOW_PUBLISHED'] }
      : { outcome: 'deny', reasons: ['VETO_WINDOW_INVALID'] },
});
