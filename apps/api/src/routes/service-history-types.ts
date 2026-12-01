import type { ErrorDefinition } from '@fixora/platform-errors';

/**
 * The shapes of the service-history composition (FIX-HO-015 plan D-4, D-5, D-7, D-9). A module with
 * no domain import, so the Home routes module and the composition share it without either reaching
 * a second domain's application entry (`ARCH_ROUTE_SINGLE_APPLICATION`).
 */

export type ProjectedStatus = 'CURRENT' | 'SUPERSEDED';

/** One page of Home Intelligence's `ListServiceHistory`, by shape (identifiers, codes, instants). */
export interface ProjectedHistoryPage {
  readonly property_id: string;
  readonly entries: readonly ProjectedHistoryEntry[];
  readonly next_after: string | null;
}

export interface ProjectedHistoryEntry {
  readonly work_order_id: string;
  readonly service_request_id: string;
  readonly completed_at: string;
  readonly source_type: string;
  readonly findings: readonly {
    readonly finding_id: string;
    readonly observed_at: string;
    readonly source_type: string;
    readonly status: ProjectedStatus;
    readonly superseded_by_finding_id: string | null;
  }[];
  readonly installed_parts: readonly {
    readonly installed_part_id: string;
    readonly work_task_id: string | null;
    readonly quantity: number;
    readonly installed_at: string;
    readonly source_type: string;
    readonly status: ProjectedStatus;
    readonly superseded_by_installed_part_id: string | null;
  }[];
  readonly outcomes: readonly {
    readonly service_outcome_id: string;
    readonly outcome_code: string;
    readonly recorded_at: string;
    readonly status: ProjectedStatus;
    readonly superseded_by_outcome_id: string | null;
  }[];
}

type Finding = ProjectedHistoryEntry['findings'][number];
type Part = ProjectedHistoryEntry['installed_parts'][number];
type Outcome = ProjectedHistoryEntry['outcomes'][number];

/**
 * The `listServiceHistory` response (`ServiceHistoryListResponse`): the projected page with the
 * trade of each entry's request (Marketplace Fulfillment) and the text the request's creator may
 * read of each current record (Service Execution), `null` where the owner returns none.
 */
export interface ServiceHistoryEntryDto extends Omit<
  ProjectedHistoryEntry,
  'findings' | 'installed_parts' | 'outcomes'
> {
  readonly trade_code: string | null;
  readonly findings: readonly (Finding & { readonly description: string | null })[];
  readonly installed_parts: readonly (Part & { readonly description: string | null })[];
  readonly outcomes: readonly (Outcome & { readonly summary: string | null })[];
}

export interface ServiceHistoryPageDto {
  readonly property_id: string;
  readonly entries: readonly ServiceHistoryEntryDto[];
  readonly next_after: string | null;
}

/**
 * Built by the bootstrap over the Fulfillment and Service Execution reads (ADR-0011 R1, S4): the
 * trade and text of a projected page, read for the requesting user. `errors` are the owner codes the
 * composition can answer besides the route's own (the route declares them).
 */
export interface ServiceHistoryText {
  readonly errors: readonly ErrorDefinition[];
  readonly compose: (
    page: ProjectedHistoryPage,
    requestingUserId: string,
  ) => Promise<ServiceHistoryPageDto>;
}
