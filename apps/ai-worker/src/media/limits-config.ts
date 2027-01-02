import {
  type DiagnosisGovernance,
  type MediaLimits,
  governanceWithMediaLimits,
  mediaLimitsFromValues,
} from '@fixora/domain-diagnosis-ai/application';
import { ConfigError, type SectionValues, defineSection, field } from '@fixora/platform-config';

const OWNER = 'FIX-VS-002';

/**
 * The governed media limits of OD-W2-02 (decided 2026-11-08), the same four keys and values as the
 * API (FIX-VS-002 F-1): the admission of an uploaded asset checks the same limits the upload request
 * did. All four are set together or not at all; unset, the admission keeps refusing with
 * `DIAGNOSIS_MEDIA_LIMITS_NOT_SET` (fail closed). The manifests of each environment hold the values.
 */
export const diagnosisMediaSection = defineSection('diagnosisMedia', {
  DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES: field
    .string({
      description:
        'The media types a case may carry, comma-separated lower-case type/subtype values (OD-W2-02). Set together with the other three DIAGNOSIS_MEDIA_* keys or not at all',
      owner: OWNER,
    })
    .optional(),
  DIAGNOSIS_MEDIA_MAX_SIZE_BYTES: field
    .integer({
      min: 1,
      description: 'The largest single media object, in bytes (OD-W2-02)',
      owner: OWNER,
    })
    .optional(),
  DIAGNOSIS_MEDIA_MAX_ASSETS_PER_CASE: field
    .integer({
      min: 1,
      description: 'The most uploads one case may hold (OD-W2-02)',
      owner: OWNER,
    })
    .optional(),
  DIAGNOSIS_MEDIA_MAX_DURATION_SECONDS: field
    .integer({
      min: 1,
      description: 'The longest video or audio, in seconds (OD-W2-02)',
      owner: OWNER,
    })
    .optional(),
});

export type DiagnosisMediaConfig = SectionValues<typeof diagnosisMediaSection.fields>;

const KEYS = Object.keys(
  diagnosisMediaSection.fields,
) as readonly (keyof typeof diagnosisMediaSection.fields)[];

/** A finding per key, so the start of the worker prints which setting is refused, never a value. */
function refuse(
  code: 'CONFIG_MISSING' | 'CONFIG_INVALID',
  keys: typeof KEYS,
  message: string,
): never {
  throw new ConfigError(
    keys.map((key) => ({
      code,
      section: diagnosisMediaSection.name,
      key,
      message,
      owner: diagnosisMediaSection.fields[key].spec.owner,
    })),
  );
}

/** The limits from the loaded section, or `null` while none is set; a refusal names the keys. */
export function mediaLimitsFromConfig(config: DiagnosisMediaConfig): MediaLimits | null {
  const missing = KEYS.filter((key) => config[key] === undefined);
  if (missing.length > 0 && missing.length < KEYS.length) {
    refuse(
      'CONFIG_MISSING',
      missing,
      `is missing: ${KEYS.join(', ')} are set together or not at all`,
    );
  }
  try {
    return mediaLimitsFromValues({
      allowedContentTypes: config.DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES,
      maxSizeBytes: config.DIAGNOSIS_MEDIA_MAX_SIZE_BYTES,
      maxAssetsPerCase: config.DIAGNOSIS_MEDIA_MAX_ASSETS_PER_CASE,
      maxDurationSeconds: config.DIAGNOSIS_MEDIA_MAX_DURATION_SECONDS,
    });
  } catch {
    // the three numbers are judged by their own fields, so only the list can be refused here
    return refuse(
      'CONFIG_INVALID',
      ['DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES'],
      'must be a comma-separated list of distinct lower-case type/subtype values',
    );
  }
}

/**
 * The governance the media jobs compose: an explicit one (a test composition) wins; otherwise the
 * placeholder governance carrying the configured limits (`null` while the keys are unset).
 */
export function governanceFor(
  explicit: DiagnosisGovernance | undefined,
  limits: MediaLimits | null,
): DiagnosisGovernance {
  return explicit ?? governanceWithMediaLimits(limits);
}
