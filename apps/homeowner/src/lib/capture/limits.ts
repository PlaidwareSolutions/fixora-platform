import type { CaptureRequirementsResponse } from '@fixora/api-client';

/**
 * Local validation against the limits the server returned (FIX-HO-005 D9; Client Standard
 * section 15). The client holds no limit of its own: every number and every allowed type comes from
 * `GetCaptureRequirements`. While the server states none (`media_limits` is `null`, OD-W2-02) no
 * asset can be validated and capture is not offered. The server checks the same limits again on the
 * upload request; this check only saves a round trip and explains the refusal.
 */
export type MediaLimits = NonNullable<CaptureRequirementsResponse['media_limits']>;

export type Refusal = 'empty' | 'type' | 'size' | 'count';

export type Validation =
  | { readonly ok: true; readonly contentType: string }
  | { readonly ok: false; readonly reason: Refusal };

/** `video/webm;codecs=vp9` is `video/webm`: the server signs and checks a bare type. */
export function baseType(raw: string): string {
  return (raw.split(';')[0] ?? '').trim().toLowerCase();
}

/** The upload purpose of the media contract: the audio family is `diagnostic_audio`, only it. */
export function purposeOf(contentType: string): 'diagnostic_audio' | 'diagnostic_original' {
  return contentType.startsWith('audio/') ? 'diagnostic_audio' : 'diagnostic_original';
}

export function validateAsset(
  asset: { readonly type: string; readonly size: number },
  /** Assets of the case that count against the limit (not rejected) plus those already chosen. */
  existing: number,
  limits: MediaLimits,
): Validation {
  const contentType = baseType(asset.type);
  if (!Number.isSafeInteger(asset.size) || asset.size < 1) return { ok: false, reason: 'empty' };
  if (!limits.allowed_content_types.includes(contentType)) return { ok: false, reason: 'type' };
  if (asset.size > limits.max_size_bytes) return { ok: false, reason: 'size' };
  if (existing >= limits.max_assets_per_case) return { ok: false, reason: 'count' };
  return { ok: true, contentType };
}

/** Whether a recording or capture of this family is offered at all, from the server's list. */
export function allowedFamily(limits: MediaLimits, family: 'video' | 'audio' | 'image'): string[] {
  return limits.allowed_content_types.filter((type) => type.startsWith(`${family}/`));
}
