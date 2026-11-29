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

/**
 * OD-SVC-003-02 D-4 and OD-SVC-003-03 option D (founder round 25, 2026-11-28): the closed list of
 * reasons a person may record when closing a work order whose assignment ended. The port stays so a
 * governed list can replace the provisional one later; `listVersion` is a label (it says
 * `provisional` while the list is the provisional one). No free text.
 */
export interface ServiceCloseReasons {
  readonly listName: string;
  readonly listVersion: string;
  readonly codes: readonly string[];
}

export interface ServiceCloseReasonsPort {
  current(): Promise<ServiceCloseReasons | null>;
}

/** The domain default when a composition passes no list: every close is refused (fail closed). */
export const UNCONFIGURED_CLOSE_REASONS: ServiceCloseReasonsPort = Object.freeze({
  current: () => Promise.resolve(null),
});

/**
 * PROVISIONAL closed reason list for the staff close (OD-SVC-003-03 option D, founder round 25,
 * 2026-11-28: "a provisional closed code list in code, marked provisional, as request cancellations
 * work", the Fulfillment `CANCEL_REASONS_PROVISIONAL` precedent). Exactly the five reasons the owner
 * accepted: homeowner cancelled mid-visit; technician could not continue; duplicate work order;
 * opened in error; other. The founder may replace it with a governed list through the port; nothing
 * keys behaviour on a reason, and no consequence follows from any of them.
 */
export const SERVICE_CLOSE_REASONS_PROVISIONAL = Object.freeze([
  'HOMEOWNER_CANCELLED_MID_VISIT',
  'TECHNICIAN_COULD_NOT_CONTINUE',
  'DUPLICATE_WORK_ORDER',
  'OPENED_IN_ERROR',
  'OTHER',
] as const);

/** The list's name and its version label in the audit row (`reason_list_name`, `reason_list_version`). */
export const SERVICE_CLOSE_REASONS_LIST_NAME = 'service.work-order-close-reasons';
export const SERVICE_CLOSE_REASONS_PROVISIONAL_VERSION = 'provisional-2026-11-28';

/** The port value the production composition passes (OD-SVC-003-03 option D). */
export const PROVISIONAL_CLOSE_REASONS: ServiceCloseReasonsPort = Object.freeze({
  current: () =>
    Promise.resolve(
      Object.freeze({
        listName: SERVICE_CLOSE_REASONS_LIST_NAME,
        listVersion: SERVICE_CLOSE_REASONS_PROVISIONAL_VERSION,
        codes: SERVICE_CLOSE_REASONS_PROVISIONAL,
      }),
    ),
});
