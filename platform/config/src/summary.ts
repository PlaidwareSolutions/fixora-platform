/** One declared key after loading: where it came from, never what it holds. */
export interface ConfigKeySummary {
  readonly section: string;
  readonly key: string;
  /** `set` from the source, `default` from the field's declared default, `absent` for an optional key. */
  readonly status: 'set' | 'default' | 'absent';
  readonly secret: boolean;
  readonly owner: string | undefined;
}

/**
 * Value-free description of a loaded configuration, for the startup log (FIX-PLAT-002) and
 * readiness diagnostics (FIX-OBS-001). It answers "which keys were set, defaulted or absent?" and
 * nothing else; secret and non-secret values alike are never included.
 */
export interface ConfigSummary {
  readonly keys: readonly ConfigKeySummary[];
}
