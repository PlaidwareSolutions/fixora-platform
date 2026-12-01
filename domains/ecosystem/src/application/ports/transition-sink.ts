import type { Transaction } from '@fixora/platform-database';

import type { TransitionRecord } from '../../domain/state-machines/common.js';

/**
 * Where an Ecosystem command hands its transition records, inside its own transaction (FIX-ECO-002
 * plan D-12; the FIX-ENG-002 D-14 seam). FIX-ECO-004 registers the payload contracts of the eight
 * section 9 events and replaces the pending sink with the outbox writer, so each event is written in
 * the transaction of its state change. A sink that throws rolls the command back.
 */
export interface TransitionContext {
  readonly operation: string;
  readonly actor: { readonly type: 'user' | 'system'; readonly id: string };
}

export interface TransitionSink {
  /** `PENDING` until FIX-ECO-004; a test pins the kind the composition uses. */
  readonly kind: 'PENDING' | 'OUTBOX';
  record(
    tx: Transaction,
    records: readonly TransitionRecord[],
    context: TransitionContext,
  ): Promise<void>;
}

/** Writes nothing and opens nothing: the window until FIX-ECO-004 (no event is published yet). */
export const PENDING_TRANSITION_SINK: TransitionSink = Object.freeze({
  kind: 'PENDING' as const,
  record: () => Promise.resolve(),
});

/**
 * The event each record announces (specification section 9), for FIX-ECO-004's writer. `NO_EVENT`:
 * section 9 names none for the move, and none is invented. A record the map does not hold is the
 * writer's `TypeError`, so a new operation cannot ship without deciding its event.
 */
export const NO_EVENT = 'NO_EVENT';

export const EVENT_OF_RECORD: Readonly<Record<string, string>> = Object.freeze({
  'Partner:createPartner': 'PARTNER_CREATED',
  'Integration:createIntegration': NO_EVENT,
  'Integration:configureIntegration': 'INTEGRATION_CONFIGURED',
  'Integration:startIntegrationTest': NO_EVENT,
  'Integration:failIntegrationTest': NO_EVENT,
  'Integration:activateIntegration': 'INTEGRATION_ACTIVATED',
  'Integration:degradeIntegration': 'INTEGRATION_DEGRADED',
  // section 9 names no recovery event
  'Integration:recoverIntegration': NO_EVENT,
  'Integration:disableIntegration': 'INTEGRATION_DISABLED',
  'ExternalIdentifier:mapExternalIdentifier': 'EXTERNAL_IDENTIFIER_MAPPED',
  'ExternalCatalogReference:syncExternalCatalog': 'EXTERNAL_CATALOG_SYNCED',
});
