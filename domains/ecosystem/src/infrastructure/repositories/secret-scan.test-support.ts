/**
 * The patterns behind the FIX-ECO-001 AC-3 tests (decision D-16), shared by the static scan of the
 * migration text (`secret-columns.test.ts`) and the live scan of `information_schema`
 * (`schema.integration.test.ts`). Test-only.
 */

/** The names a secret value would hide behind. */
export const SECRET_NAME =
  /(^|_)(secret|secrets|password|passwd|passphrase|token|tokens|credential|credentials|api_key|apikey|private_key|signing_key|hmac|signature|bearer|cipher|ciphertext|encrypted|salt|otp|pin)(_|$)/;

/** Column types that could carry a secret or a payload blob. */
export const BLOB_TYPE = /^(bytea|json|jsonb)\b/;
