import { createHash } from 'node:crypto';

/**
 * A stable operation id (FIX-ENG-004 D-6, D-9, D-10; the FIX-SVC-004 and FIX-FUL-004 D-12 shape): the
 * same `(scope, parts)` always gives the same uuid, so a redelivery or a crashed job run replays
 * (the command answers `unchanged`, a claim finds its key) instead of acting twice. Not a secret,
 * not random. The uuid shape is cut from the digest with one pattern.
 */
export function derivedOperationId(scope: string, ...parts: readonly string[]): string {
  const hex = createHash('sha256')
    .update(`engagement:${scope}:${parts.join(':')}`)
    .digest('hex');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5');
}
