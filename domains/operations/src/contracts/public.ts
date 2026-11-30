/**
 * @fixora/domain-operations - public application contract (`contracts/public.ts`).
 *
 * FIX-OPS-001: the closed vocabularies, as constants and types only. No DTO is published: the
 * queries that return them, and so their shape, are FIX-OPS-002's. This file is the domain's sole
 * public entry point ("." in the exports map): other domains and applications can import nothing
 * else from this package. No repository, row, SQL, `Transaction` or persistence type is exported,
 * and no note text is named; the contract test holds the runtime export list. The commands and
 * queries arrive with FIX-OPS-002.
 */
export { MANUAL_ACTION_STATES, OPS_CASE_STATES } from '../domain/value-objects/vocabulary.js';
export type { ManualActionState, OpsCaseState } from '../domain/value-objects/vocabulary.js';
