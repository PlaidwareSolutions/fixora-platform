import { isUnresolved } from '@fixora/platform-policy';

/**
 * The deployment environment rules of founder round 25 (2026-11-28; FIX-RISK-009 plan section 12,
 * R25-1). Two rules are relaxed in Development and Staging only:
 *
 * - OD-RISK-009-03: one person may open and decide the same claim (`DecideClaim`);
 * - the TEST lists of OD-W5-14, OD-W6-15 and OD-W6-16: a policy version holding a value that begins
 *   `TEST_` may be approved (`ApprovePolicyVersion`).
 *
 * The environment is the configured `APP_ENV` (`@fixora/platform-config`), composed into the Trust &
 * Risk routes by the api bootstrap and passed by the route as command input, as the approve route
 * passes it for OD-0010-1. No request field or header reaches it, so a client can neither read nor
 * set it. **Fail closed:** anything other than exactly `development` or `staging` (`production`, an
 * unset value, another spelling or letter case, any other type) keeps the Production rule.
 */
export function relaxesProductionRules(environment: unknown): boolean {
  return environment === 'development' || environment === 'staging';
}

/** The prefix that marks a test value (the owner's decision on the TEST lists, 2026-11-28). */
export const TEST_VALUE_PREFIX = 'TEST_';

/** A string that begins `TEST_` once leading white space is dropped, in any letter case. */
function isTestString(value: unknown): boolean {
  return typeof value === 'string' && value.trimStart().toUpperCase().startsWith(TEST_VALUE_PREFIX);
}

/**
 * True when a policy version value, or any entry of a list value, begins with `TEST_` (review of
 * pull request #494: after leading white space and in any letter case, so ` TEST_X` and `test_x`
 * count too). G-SVC-006-1: so does a version that marks itself a sample with `placeholder: true` (the
 * minimum job price), so a placeholder is neither approved nor activated in Production. In a policy
 * that has that mark, a value that waits for a decision (`unresolved`) is a placeholder too. In every
 * other policy it is not: those commands fail closed on it, and it may be in force in Production
 * (ADR-0010; the gauge `trust_risk.policy.placeholder_active` counts such versions).
 */
export function holdsTestValue(conditions: Readonly<Record<string, unknown>>): boolean {
  if (conditions.placeholder === true) return true;
  if ('placeholder' in conditions && Object.values(conditions).some(isUnresolved)) return true;
  return Object.values(conditions).some((value) =>
    Array.isArray(value) ? value.some(isTestString) : isTestString(value),
  );
}
