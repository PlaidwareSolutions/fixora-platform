import { createHash } from 'node:crypto';

/**
 * Invariant 4, the deterministic assignment rule (FIX-INT-003 decision D-9). Self-contained on
 * purpose: it imports nothing but `node:crypto`, so the cross-process test can load this very file
 * in a fresh Node process and compare.
 *
 * The variant is a pure function of the experiment key, the experiment version and the subject, and
 * of the variant list with its split, which are INPUTS: no list or split is stored (lead item
 * G-INT-001-2) and none is invented here. The rule:
 *  1. the variants are ordered by code (so the order a caller lists them in does not matter);
 *  2. the bucket is SHA-256 of the JSON array `[experimentKey, experimentVersion, subjectUserId]`,
 *     read as an unsigned integer, modulo the sum of the weights;
 *  3. the variant is the first whose running weight total exceeds the bucket.
 * No clock, no randomness, no environment, no state: the same inputs give the same variant in any
 * process, on any machine. Determinism holds per experiment version only while that version's
 * variant list is fixed; recording and freezing it is G-INT-001-2's (plan section 7).
 */

export interface Variant {
  /** An opaque upper-case code (FIX-INT-001 `variant_code`). */
  readonly code: string;
  /** A whole number from 1: the variant's share is its weight over the sum of the weights. */
  readonly weight: number;
}

const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A non-empty list of distinct codes with whole positive weights whose sum is a safe integer. */
export function isVariantList(value: unknown): value is readonly Variant[] {
  if (!Array.isArray(value) || value.length === 0) return false;
  const codes = new Set<string>();
  let total = 0;
  for (const entry of value as unknown[]) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return false;
    const variant = entry as Record<string, unknown>;
    if (!Object.keys(variant).every((key) => key === 'code' || key === 'weight')) return false;
    if (typeof variant.code !== 'string' || !CODE.test(variant.code)) return false;
    if (typeof variant.weight !== 'number' || !Number.isSafeInteger(variant.weight)) return false;
    if (variant.weight < 1 || codes.has(variant.code)) return false;
    codes.add(variant.code);
    total += variant.weight;
  }
  return Number.isSafeInteger(total);
}

/** The deterministic variant of one subject in one experiment version. */
export function variantFor(
  experimentKey: string,
  experimentVersion: number,
  subjectUserId: string,
  variants: readonly Variant[],
): string {
  if (typeof experimentKey !== 'string' || !CODE.test(experimentKey)) {
    throw new TypeError('variantFor: experimentKey must be an upper-case code');
  }
  if (!Number.isSafeInteger(experimentVersion) || experimentVersion < 1) {
    throw new TypeError('variantFor: experimentVersion must be a positive integer');
  }
  if (typeof subjectUserId !== 'string' || !UUID.test(subjectUserId)) {
    throw new TypeError('variantFor: subjectUserId must be a lowercase uuid');
  }
  if (!isVariantList(variants)) {
    throw new TypeError('variantFor: variants must be a list of distinct codes with weights');
  }
  const ordered = [...variants].sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  const total = ordered.reduce((sum, v) => sum + v.weight, 0);
  const digest = createHash('sha256')
    .update(JSON.stringify([experimentKey, experimentVersion, subjectUserId]))
    .digest('hex');
  const bucket = BigInt(`0x${digest}`) % BigInt(total);
  let reached = BigInt(0);
  for (const variant of ordered) {
    reached += BigInt(variant.weight);
    if (bucket < reached) return variant.code;
  }
  throw new Error('variantFor: the bucket fell outside the weights');
}
