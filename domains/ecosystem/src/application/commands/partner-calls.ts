import { PROVIDER_REJECTED, isProviderFailure } from '@fixora/platform-adapters';
import type { CatalogPage, PartnerPort } from '@fixora/platform-integrations';
import { getContext } from '@fixora/platform-observability';
import { AppError } from '@fixora/platform-errors';
import { randomUUID } from 'node:crypto';

import {
  INTEGRATION_ADAPTER_NOT_COMPOSED,
  INTEGRATION_PARTNER_UNAVAILABLE,
} from '../../domain/errors/integration-errors.js';
import { isExternalToken, isRecord } from '../../domain/value-objects/checks.js';
import type { IntegrationTestOutcome } from '../../domain/value-objects/vocabulary.js';
import type { EcosystemRuntime } from './runtime.js';

/**
 * The two partner calls of FIX-ECO-002 (plan D-6, D-17), made only through the FIX-ECO-006
 * `PartnerPort` (invariant 1): the connection test and one catalogue page. Each runs under the named
 * deadline of FIX-ECO-006 (`OUTBOUND_DELIVERY_SETTINGS.timeoutMs`), with a cancellation the adapter
 * may read, and is made before the command writes any row (ADR-0011 S3). Ambiguity is never success
 * (Constitution section 23; specification section 17).
 */

const NOT_ANSWERED = Symbol('not answered');

async function withDeadline<T>(
  runtime: EcosystemRuntime,
  call: (cancellation: AbortSignal) => Promise<T>,
): Promise<T | typeof NOT_ANSWERED> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof NOT_ANSWERED>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(NOT_ANSWERED);
    }, runtime.partnerCallTimeoutMs);
  });
  try {
    return await Promise.race([call(controller.signal), deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

const contextOf = (cancellation: AbortSignal) =>
  Object.freeze({ correlationId: getContext()?.correlation_id ?? randomUUID(), cancellation });

/** The composed adapter of an integration, or `INTEGRATION_ADAPTER_NOT_COMPOSED` before any write. */
export function adapterOf(runtime: EcosystemRuntime, adapterKey: string): PartnerPort {
  const adapter = runtime.adapter(adapterKey);
  if (adapter?.adapterKey !== adapterKey) {
    throw new AppError(INTEGRATION_ADAPTER_NOT_COMPOSED);
  }
  return adapter;
}

/**
 * The connection test (plan D-6). `PASSED` only for an answer whose `healthy` is exactly `true`;
 * `REFUSED` for `healthy: false` and for the partner's definite refusal (`PROVIDER_REJECTED`);
 * `AMBIGUOUS` for everything else: a timeout, an unknown or invalid outcome, an unavailable
 * provider, any other throw or shape. It never throws.
 */
export async function probeConnection(
  runtime: EcosystemRuntime,
  adapter: PartnerPort,
): Promise<IntegrationTestOutcome> {
  try {
    const answer: unknown = await withDeadline(runtime, (signal) =>
      adapter.testConnection(contextOf(signal)),
    );
    if (answer === NOT_ANSWERED || !isRecord(answer)) return 'AMBIGUOUS';
    // exactly the booleans: a truthy or falsy lookalike is not an answer (`answer` is unknown here)
    if (answer.healthy === true) return 'PASSED';
    if (answer.healthy === false) return 'REFUSED';
    return 'AMBIGUOUS';
  } catch (error) {
    return isProviderFailure(error) && error.code === PROVIDER_REJECTED.code
      ? 'REFUSED'
      : 'AMBIGUOUS';
  }
}

/**
 * One catalogue page (FIX-ECO-006 `fetchCatalogPage`). Anything but a complete, well-formed page in
 * time is `INTEGRATION_PARTNER_UNAVAILABLE`, so nothing of a partial or ambiguous answer is
 * recorded.
 */
export async function fetchCatalogPage(
  runtime: EcosystemRuntime,
  adapter: PartnerPort,
  cursor: string | null,
): Promise<CatalogPage> {
  let page: unknown;
  try {
    page = await withDeadline(runtime, (signal) =>
      adapter.fetchCatalogPage({ cursor }, contextOf(signal)),
    );
  } catch {
    throw new AppError(INTEGRATION_PARTNER_UNAVAILABLE);
  }
  if (
    page === NOT_ANSWERED ||
    !isRecord(page) ||
    !Array.isArray(page.entries) ||
    !(page.nextCursor === null || isExternalToken(page.nextCursor)) ||
    !page.entries.every(
      (entry: unknown) =>
        isRecord(entry) &&
        isExternalToken(entry.externalId) &&
        isExternalToken(entry.sourceVersion),
    )
  ) {
    throw new AppError(INTEGRATION_PARTNER_UNAVAILABLE);
  }
  return page as unknown as CatalogPage;
}
