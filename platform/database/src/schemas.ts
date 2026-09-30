/**
 * The fourteen approved PostgreSQL logical schemas and their owners, transcribed from the Data
 * Architecture Specification section 3 (the same list as Initial Deployment Specification sections
 * 8 and 9 and the thirteen domain specifications). One physical cluster, strict logical
 * ownership: a domain never writes another domain's schema (Architecture Constitution section 7;
 * Data Architecture section 4). This registry declares names and owners; it creates nothing.
 *
 * Adding, renaming or re-owning a schema is a material architecture change (Constitution section
 * 31): change the specification first, then this transcription. The unit tests hold this list
 * against the thirteen domain manifests' `owns.schema`.
 */
export interface ApprovedSchema {
  /** The PostgreSQL schema name, exactly as created. */
  readonly name: SchemaName;
  /** The owning domain or capability, verbatim from Data Architecture section 3. */
  readonly owner: string;
  /** The owning workspace package, verbatim from Data Architecture section 3. */
  readonly package: string;
}

export const SCHEMA_NAMES = Object.freeze([
  'identity',
  'home',
  'diagnosis',
  'supply',
  'fulfillment',
  'service',
  'commerce',
  'risk',
  'engagement',
  'growth',
  'operations',
  'intelligence',
  'ecosystem',
  'platform',
] as const);

export type SchemaName = (typeof SCHEMA_NAMES)[number];

const approved = (name: SchemaName, owner: string, pkg: string): ApprovedSchema =>
  Object.freeze({ name, owner, package: pkg });

/** Data Architecture section 3, row by row, in its order. */
export const APPROVED_SCHEMAS: readonly ApprovedSchema[] = Object.freeze([
  approved('identity', 'Customer & Identity', 'customer-identity'),
  approved('home', 'Home Intelligence', 'home-intelligence'),
  approved('diagnosis', 'Diagnosis & AI', 'diagnosis-ai'),
  approved('supply', 'Marketplace Supply', 'marketplace-supply'),
  approved('fulfillment', 'Marketplace Fulfillment', 'marketplace-fulfillment'),
  approved('service', 'Service Execution', 'service-execution'),
  approved('commerce', 'Commerce', 'commerce'),
  approved('risk', 'Trust & Risk', 'trust-risk'),
  approved('engagement', 'Engagement', 'engagement'),
  approved('growth', 'Growth & Demand Orchestration', 'growth'),
  approved('operations', 'Operations', 'operations'),
  approved('intelligence', 'Intelligence Platform', 'intelligence'),
  approved('ecosystem', 'Ecosystem Platform', 'ecosystem'),
  approved('platform', 'Shared platform infrastructure', 'platform/*'),
]);

const names: ReadonlySet<string> = new Set<string>(SCHEMA_NAMES);

/** Whether `value` names one of the fourteen approved schemas. */
export function isApprovedSchema(value: unknown): value is SchemaName {
  return typeof value === 'string' && names.has(value);
}
