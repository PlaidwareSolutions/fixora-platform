import { createHash } from 'node:crypto';

import { isUuid } from './checks.js';

/** What the media jobs derive from a video (FIX-DIAG-006 plan D-6): key frames and its audio track. */
export type DerivedStep = 'frames' | 'audio';

function uuidOf(name: string): string {
  const bytes = createHash('sha256').update(name).digest().subarray(0, 16);
  // version 5 layout (name based) and the RFC 4122 variant, so the value is an ordinary uuid
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * The id of the `index`-th object of `step` derived from `sourceAssetId` (plan D-7). It is a function
 * of the three, never random, so a retried job names the same asset and the same private key and a
 * repeated run produces one result (AC-04). The value reveals nothing but the source's own id.
 */
export function derivedAssetId(sourceAssetId: string, step: DerivedStep, index: number): string {
  if (!isUuid(sourceAssetId)) {
    throw new TypeError('derivedAssetId: sourceAssetId must be a lowercase uuid');
  }
  if ((step as string) !== 'frames' && (step as string) !== 'audio') {
    throw new TypeError('derivedAssetId: unknown step');
  }
  if (!Number.isSafeInteger(index) || index < 0) {
    throw new TypeError('derivedAssetId: index must be a non-negative integer');
  }
  return uuidOf(`fixora.diagnosis.derived-media:${sourceAssetId}:${step}:${String(index)}`);
}

/** The id of revision 1 of the transcript of an audio asset (plan D-7). */
export function transcriptId(audioAssetId: string): string {
  if (!isUuid(audioAssetId)) {
    throw new TypeError('transcriptId: audioAssetId must be a lowercase uuid');
  }
  return uuidOf(`fixora.diagnosis.transcript:${audioAssetId}:1`);
}

/**
 * The operation id of one job step on one asset (plan D-7): stable across attempts, so the commands
 * of a retry carry the id of the first run. The commands are idempotent by recorded state, and the
 * id lets a log line, an audit row and a job failure be tied to one step.
 */
export function mediaJobOperationId(assetId: string, step: string): string {
  if (!isUuid(assetId))
    throw new TypeError('mediaJobOperationId: assetId must be a lowercase uuid');
  if (!/^[A-Za-z]{1,32}$/.test(step)) throw new TypeError('mediaJobOperationId: unknown step');
  return uuidOf(`fixora.diagnosis.media-job:${assetId}:${step}`);
}
