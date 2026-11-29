import type { ErrorDefinition } from '@fixora/platform-errors';

/**
 * The shapes of the technician brief's three owner-domain reads (FIX-TECH-006). A module with no
 * domain import, so the Fulfillment route and the composition share it without either reaching a
 * second domain's application entry (ARCH_ROUTE_SINGLE_APPLICATION).
 */
/** What Diagnosis answers for the brief (the facade's DTO, by shape: no other domain is imported here). */
export interface BriefResult {
  readonly state: 'READY' | 'STOPPED';
  readonly safety: { readonly notice: string };
  readonly recommendations: readonly {
    readonly text: string;
    readonly source_type: string;
    readonly confidence: number | null;
  }[];
  readonly presentation: Readonly<Record<string, unknown>> | null;
  readonly equipment_id: string | null;
}

export interface BriefMediaResult {
  readonly state: 'AVAILABLE' | 'NOT_RELEASED';
  readonly assets: readonly {
    readonly asset_id: string;
    readonly content_type: string;
    readonly read_url: string;
    readonly expires_at: string;
  }[];
}

export interface BriefPropertyContext {
  readonly equipment: {
    readonly category_key: string;
    readonly model: string | null;
    readonly serial: string | null;
  } | null;
  readonly systems: readonly { readonly category_key: string }[];
  readonly facts: readonly {
    readonly subject: string;
    readonly attribute: string;
    readonly value: string | number | boolean | null;
    readonly status: string;
  }[];
}

/**
 * FIX-SVC-008 D-11 (review MAJOR-2): the property's equipment items a technician may name: every
 * id, the category of the case's own equipment only (`null` for the others), the systems' categories.
 */
export interface BriefEquipmentList {
  readonly equipment: readonly {
    readonly equipment_id: string;
    readonly category_key: string | null;
  }[];
  readonly systems: readonly { readonly category_key: string }[];
}

/**
 * The three owner-domain reads behind `getTechnicianDiagnosticBrief` (FIX-TECH-006 D1: composed in the
 * API layer, ADR-0011 R1/S4, each on its own connection). `errors` are the Diagnosis definitions the
 * route declares (`DIAGNOSIS_RESULT_NOT_READY`, `DIAGNOSIS_STORAGE_UNAVAILABLE`), passed in so this
 * module imports one domain only.
 */
export interface TechnicianBriefReaders {
  readonly errors: readonly ErrorDefinition[];
  /** `undefined` when the case is unknown. */
  readonly brief: (caseId: string) => Promise<BriefResult | undefined>;
  readonly media: (input: {
    readonly caseId: string;
    readonly userId: string;
    readonly requestId: string;
  }) => Promise<BriefMediaResult>;
  /** `undefined` when the property is unknown or archived. */
  readonly propertyContext: (
    propertyId: string,
    equipmentId: string | null,
  ) => Promise<BriefPropertyContext | undefined>;
  /**
   * FIX-SVC-008 D-11: the property's equipment list for `listTechnicianPropertyEquipment`, under the
   * brief's access rule; `undefined` when the property is unknown or archived.
   */
  readonly equipment: (
    propertyId: string,
    caseEquipmentId: string | null,
  ) => Promise<BriefEquipmentList | undefined>;
}
