/**
 * The governed configuration the commands read that is not (yet) a declared policy (FIX-SVC-002
 * plan D-15): the outcome codes answer `null` while nothing is configured, and the command then
 * refuses: no outcome code is invented (OD-SVC-002-02). The completion conditions of OD-W5-08 are a
 * declared policy evaluated through Trust & Risk since review M4 (`ports/policy.ts`).
 */

/** OD-SVC-002-02: the closed list of outcome codes a person may record. */
export interface ServiceOutcomeCodes {
  readonly listName: string;
  readonly listVersion: number;
  readonly codes: readonly string[];
}

export interface ServiceOutcomeCodesPort {
  current(): Promise<ServiceOutcomeCodes | null>;
}

/** The production source while nothing is configured. */
export const UNCONFIGURED: ServiceOutcomeCodesPort = Object.freeze({
  current: () => Promise.resolve(null),
});
