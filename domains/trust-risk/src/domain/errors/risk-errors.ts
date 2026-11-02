import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-RISK-001';

/**
 * The stable errors of the Trust & Risk foundation (FIX-RISK-001, decisions D3 and D11). Only the
 * two codes this requirement owns are defined here: `POLICY_SCOPE_CONFLICT`, the not-found codes
 * and the illegal-transition codes are FIX-RISK-003's (its step 5 defines the Trust & Risk error
 * codes), and a stale save is the platform `VERSION_CONFLICT` of FIX-API-004. Messages are fixed
 * text. No definition here is raised with `details` naming a scope value, a parameter value, a hold
 * reason, a subject or an evaluation context: `POLICY_SCOPE_INVALID` carries only
 * `details.reason`, a code from the closed set `POLICY_SCOPE_INVALID_REASONS`, and
 * `RISK_WRITE_REJECTED` carries no details at all.
 */

/**
 * ADR-0010 PE-2: a version scope with a missing ancestor, a malformed ISO 3166 code, a malformed
 * Market or Service Region identifier, any trade node, or a level that does not exist. Raised by
 * `PolicyScope.create` before any write.
 */
export const POLICY_SCOPE_INVALID = defineError({
  code: 'POLICY_SCOPE_INVALID',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The policy scope is not valid.',
  owner: OWNER,
  description:
    'details.reason is one of missing-ancestor, malformed-country, malformed-state, state-outside-country, malformed-identifier, trade-not-supported or unknown-level; no input value is echoed.',
});

/**
 * PostgreSQL refused a Trust & Risk write that no repository outcome expects: a `CHECK`, `NOT
 * NULL`, foreign key or unique constraint the repository does not handle with `ON CONFLICT`, or one
 * of the `risk` guard triggers (immutability, no delete, append-only, exclusive activation). The
 * FIX-DATA-003 error stays on `cause` with its constraint name for server-side diagnosis; no raw
 * `DATABASE_*` code of a rejected write leaves the domain, and the unit of work rolls back.
 * Serialization and availability failures are not rejections and pass through unchanged.
 */
export const RISK_WRITE_REJECTED = defineError({
  code: 'RISK_WRITE_REJECTED',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'A trust and risk record could not be written.',
  owner: OWNER,
});

/** Every error definition of this domain, for a bootstrap's or tool's catalog composition. */
export const RISK_ERRORS = Object.freeze([POLICY_SCOPE_INVALID, RISK_WRITE_REJECTED] as const);
