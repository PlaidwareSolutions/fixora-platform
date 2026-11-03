/**
 * @fixora/domain-home-intelligence - the cross-domain facade (`contracts/public.ts`, entry `.`).
 *
 * FIX-HOME-002 decision D1 (ADR-0011 T2; OD-ID-002-04): the Home Intelligence response DTOs, as
 * types only. No other domain consumes a Home Intelligence query in Wave 1, so no facade function
 * is exported yet; FIX-HOME-006 adds the first (its geography query) together with its consumer.
 * The commands and queries are reached through the composition-root entry `./application` only,
 * because the commands run in the request transaction. Nothing here accepts, returns or joins a
 * caller's `Transaction`, and nothing here exports a repository (AC-12).
 */
export type * from '../application/queries/dto.js';
