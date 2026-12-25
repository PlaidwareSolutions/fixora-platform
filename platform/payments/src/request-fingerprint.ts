import { createHash } from 'node:crypto';

import { type Money, isMoney, toWire } from '@fixora/money';
import { isRecord } from '@fixora/shared-types';

import type { MutatingInputs, MutatingOperation, ReleaseAuthorizationInput } from './ports.js';
import type { CallRow } from './record.js';

/**
 * What a recorded call asked for, as its fingerprint keeps it (ADR-0019 PC-3). Internal, apart from what
 * `calls.ts` re-exports.
 */
export type PaymentCallRequest = {
  [O in MutatingOperation]: { readonly operation: O; readonly input: MutatingInputs[O] };
}[MutatingOperation];

/**
 * Canonical JSON of a request: keys sorted, properties whose value is `undefined` left out (as JSON
 * leaves them out; review minor), `Money` as its wire object, `Date` as ISO text.
 */
function canonical(value: unknown): string {
  if (isMoney(value)) return canonical(toWire(value));
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item)).join(',')}]`;
  if (isRecord(value)) {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** The SHA-256 of the canonical request: what a repeated claim must match (PC-3). */
export function paymentCallFingerprint(provider: string, call: PaymentCallRequest): string {
  return createHash('sha256')
    .update(canonical({ provider, operation: call.operation, input: call.input }))
    .digest('hex');
}

/**
 * Review of G-COM-004-1 (ADR-0023 RH-9): whether the provider named the very hold this release asked it
 * to end. The record keeps no hold, only the fingerprint of the request, so the request is built again
 * from the reference the provider named: another hold gives another fingerprint. Without this, news of
 * another hold of the same amount would say that this one was freed. A statement that names no hold
 * says nothing about this one. Always true for another operation, whose answer names an object of its own.
 */
export function namesTheAskedHold(
  row: Pick<CallRow, 'operation' | 'operation_id' | 'provider' | 'request_fingerprint'>,
  asked: Money | null,
  reference: string | null,
): boolean {
  if (row.operation !== 'releaseAuthorization') return true;
  if (asked === null || reference === null) return false;
  const input: ReleaseAuthorizationInput = {
    operationId: row.operation_id,
    authorizationReference: reference,
    amount: asked,
  };
  return (
    paymentCallFingerprint(row.provider, { operation: 'releaseAuthorization', input }) ===
    row.request_fingerprint
  );
}
