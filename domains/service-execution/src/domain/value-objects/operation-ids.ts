import { createHash } from 'node:crypto';

/**
 * A stable operation id (FIX-SVC-004 D-7, D-8; the FIX-FUL-004 D-12 shape): the same `(scope, parts)`
 * always gives the same uuid, so a redelivery of an event whose effect already committed replays
 * (the command answers `unchanged`, a consumer's claim finds its key) instead of acting twice. Not a
 * secret, not random. The uuid shape is cut from the digest with one pattern, so no layout number is
 * written in the application layer.
 */
export function derivedOperationId(scope: string, ...parts: readonly string[]): string {
  const hex = createHash('sha256')
    .update(`service-execution:${scope}:${parts.join(':')}`)
    .digest('hex');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5');
}
