import { definePolicy } from '@fixora/platform-policy';

/**
 * The technician compliance policy (FIX-RISK-013 decisions D-2 to D-4; Trust & Risk specification
 * sections 14 and 17; ADR-0010 PE-3, PE-17, PE-25): the versioned source of the requirement set
 * Marketplace Supply evaluates a technician against. The definition holds structure only. Which
 * credentials a trade requires is OD-W3-02 (the founder with counsel) and which insurance types are
 * required is OD-W3-03 (the broker): no credential code, trade, insurance type or limit is written
 * here. Both parameters are supplied by a policy version; with no active version, or a version that
 * names `unresolved('OD-W3-02')`, evaluation fails closed (`POLICY_UNRESOLVED`) and Supply treats the
 * technician as not eligible.
 *
 * An empty credential list, or an entry outside the Supply grammar (a code that is not an upper-case token, a skill id that is not a uuid), is never "nothing is required": it is a deny, because it is also what a
 * mapping fault looks like (a trade that truly needs no credential is a question for OD-W3-02). A
 * required insurance type is one more entry of `requiredCredentialCodes`; a minimum coverage amount
 * has no field yet (OD-W3-03, plan hand-off H-2).
 *
 * The context carries the kind of subject and nothing else: no identifier and no personal data
 * (PE-25).
 */
export const contextSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['subjectKind'],
  properties: {
    subjectKind: { type: 'string', enum: ['technician'] },
  },
};

/**
 * The grammar of Supply's requirement set (mirrored here, never imported): an opaque upper-case code and
 * a lower-case uuid skill id. A value outside it would be recorded as published and then silently
 * refused by Supply, so the policy denies it (REQUIREMENT_SET_INVALID).
 */
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const technicianCompliancePolicy = definePolicy({
  name: 'trust-risk.technician-compliance',
  owner: 'trust-risk',
  description:
    'The requirement set a technician is evaluated against: the credentials and skills the active version requires. An empty credential list is refused.',
  parameters: { requiredCredentialCodes: 'string-list', requiredSkillIds: 'string-list' },
  reasons: ['REQUIREMENT_SET_PUBLISHED', 'REQUIREMENT_SET_EMPTY', 'REQUIREMENT_SET_INVALID'],
  evaluate: (_context, values) => {
    if (values.requiredCredentialCodes.length === 0) {
      return { outcome: 'deny', reasons: ['REQUIREMENT_SET_EMPTY'] };
    }
    const wellFormed =
      values.requiredCredentialCodes.every((code) => CODE.test(code)) &&
      values.requiredSkillIds.every((id) => UUID.test(id));
    if (!wellFormed) {
      return { outcome: 'deny', reasons: ['REQUIREMENT_SET_INVALID'] };
    }
    return { outcome: 'allow', reasons: ['REQUIREMENT_SET_PUBLISHED'] };
  },
});

/** The policy name the requirement-set read evaluates. */
export const TECHNICIAN_COMPLIANCE_POLICY_NAME = 'trust-risk.technician-compliance';
