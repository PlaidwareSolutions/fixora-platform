import {
  ConfigError,
  type ConfigFinding,
  type SectionValues,
  defineSection,
  field,
} from '@fixora/platform-config';

const OWNER = 'FIX-ID-006';
const SECTION = 'privacy_export';

/**
 * The `privacy_export` configuration category (FIX-ID-006 Part C activation): the four values the
 * privacy-export storage runtime needs, each optional. All absent means the export is not composed
 * and `RequestDataExport` keeps its 503 refusal; some present means all must be
 * (`privacyExportSettingsFrom`). The values are founder data (round 15) and security bounds, set per
 * environment and never defaulted in code. Composed by `fixora-api` (the download link) and
 * `fixora-worker` (the section builders, the assembly job and the cleanup pass).
 */
export const privacyExportSection = defineSection('privacy_export', {
  PRIVACY_EXPORT_FAIL_AFTER_MS: field
    .integer({
      min: 60_000,
      max: 2_592_000_000,
      description:
        'How long after a privacy export is requested it becomes FAILED while a section is still missing, in milliseconds (founder round 15: 30-day outer deadline); set with the other PRIVACY_EXPORT_* keys or not at all',
      owner: OWNER,
    })
    .optional(),
  PRIVACY_EXPORT_READY_WINDOW_MS: field
    .integer({
      min: 60_000,
      max: 2_592_000_000,
      description:
        'How long a READY privacy export stays downloadable after it became ready, in milliseconds (founder round 15: 7 days)',
      owner: OWNER,
    })
    .optional(),
  PRIVACY_EXPORT_DOWNLOAD_LINK_SECONDS: field
    .integer({
      min: 1,
      max: 600,
      description:
        'Lifetime of a privacy export download link, in seconds (at most 600; no fallback to the store-wide signed link lifetime)',
      owner: OWNER,
    })
    .optional(),
  PRIVACY_EXPORT_STORAGE_TIMEOUT_MS: field
    .integer({
      min: 1_000,
      max: 120_000,
      description: 'Longest one privacy export storage call may take, in milliseconds',
      owner: OWNER,
    })
    .optional(),
});

export type PrivacyExportConfig = SectionValues<typeof privacyExportSection.fields>;

/** The export runtime's settings, without its storage (the composition adds the store). */
export interface PrivacyExportRuntimeSettings {
  readonly failAfterMs: number;
  readonly readyWindowMs: number;
  readonly downloadLinkSeconds: number;
  readonly storageTimeoutMs: number;
}

const KEYS = Object.freeze([
  'PRIVACY_EXPORT_FAIL_AFTER_MS',
  'PRIVACY_EXPORT_READY_WINDOW_MS',
  'PRIVACY_EXPORT_DOWNLOAD_LINK_SECONDS',
  'PRIVACY_EXPORT_STORAGE_TIMEOUT_MS',
] as const);

/**
 * The settings of a loaded `privacy_export` section, or `undefined` when none of the four keys is
 * set. A partial set throws a `ConfigError` with one `CONFIG_MISSING` finding per absent key, so the
 * process refuses to start rather than run an export it was half configured for.
 */
export function privacyExportSettingsFrom(
  config: PrivacyExportConfig,
): PrivacyExportRuntimeSettings | undefined {
  const failAfterMs = config.PRIVACY_EXPORT_FAIL_AFTER_MS;
  const readyWindowMs = config.PRIVACY_EXPORT_READY_WINDOW_MS;
  const downloadLinkSeconds = config.PRIVACY_EXPORT_DOWNLOAD_LINK_SECONDS;
  const storageTimeoutMs = config.PRIVACY_EXPORT_STORAGE_TIMEOUT_MS;
  const present: Readonly<Record<(typeof KEYS)[number], boolean>> = {
    PRIVACY_EXPORT_FAIL_AFTER_MS: failAfterMs !== undefined,
    PRIVACY_EXPORT_READY_WINDOW_MS: readyWindowMs !== undefined,
    PRIVACY_EXPORT_DOWNLOAD_LINK_SECONDS: downloadLinkSeconds !== undefined,
    PRIVACY_EXPORT_STORAGE_TIMEOUT_MS: storageTimeoutMs !== undefined,
  };
  if (KEYS.every((key) => !present[key])) return undefined;
  if (
    failAfterMs === undefined ||
    readyWindowMs === undefined ||
    downloadLinkSeconds === undefined ||
    storageTimeoutMs === undefined
  ) {
    const findings: ConfigFinding[] = KEYS.filter((key) => !present[key]).map((key) => ({
      code: 'CONFIG_MISSING',
      section: SECTION,
      key,
      message: 'is required when any other privacy export key is set (all four or none)',
      owner: OWNER,
    }));
    throw new ConfigError(findings);
  }
  return Object.freeze({ failAfterMs, readyWindowMs, downloadLinkSeconds, storageTimeoutMs });
}

/**
 * The finding a composition raises when the export settings are present and the object store is
 * not: an export cannot run without the private bucket, and starting without it would leave the
 * request route refusing while the configuration says it is on.
 */
export function privacyExportWithoutStorage(): ConfigError {
  return new ConfigError([
    {
      code: 'CONFIG_MISSING',
      section: 'storage',
      key: 'R2_BUCKET',
      message: 'the storage keys are required when the PRIVACY_EXPORT_* keys are set',
      owner: OWNER,
    },
  ]);
}
