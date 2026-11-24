/**
 * The governed configuration the commands read (ADR-0010; FIX-SVC-002 plan D-14 and D-15). Each
 * source answers `null` while nothing is configured, and the command then refuses: completion is
 * never allowed by default (OD-W5-08) and no outcome code is invented (OD-SVC-002-02). The
 * production composition answers `null` for both until the founder supplies the content.
 */

/** OD-W5-08 option B: one versioned list for all trades, shape `CompletionConditions` (FIX-SVC-003 D-7). */
export interface CompletionConditionsPort {
  current(): Promise<unknown>;
}

/** OD-SVC-002-02: the closed list of outcome codes a person may record. */
export interface ServiceOutcomeCodes {
  readonly listName: string;
  readonly listVersion: number;
  readonly codes: readonly string[];
}

export interface ServiceOutcomeCodesPort {
  current(): Promise<ServiceOutcomeCodes | null>;
}

/** The production source of both while nothing is configured. */
export const UNCONFIGURED: CompletionConditionsPort & ServiceOutcomeCodesPort = Object.freeze({
  current: () => Promise.resolve(null),
});
