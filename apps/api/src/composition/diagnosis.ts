import type { CustomerIdentityFacade } from '@fixora/domain-customer-identity';
import {
  AI_ROLLOUT_DECIDE,
  AI_ROLLOUT_PROPOSE,
  type AiRolloutStaffGrants,
  type DiagnosisApplication,
  type DiagnosisApplicationOptions,
  type LabelReadingComposition,
  type MediaConsentPort,
  type PropertyAccessPort,
  type RetentionHoldPort,
  type SafetyPolicyPort,
  type TradeCatalogPort,
  createDiagnosisApplication,
  createDiagnosisBookingReader,
  type MediaLimits,
  governanceWithEvidenceReturns,
} from '@fixora/domain-diagnosis-ai/application';
import type { MarketplaceSupplyFacade } from '@fixora/domain-marketplace-supply';
import type { TrustRiskFacade } from '@fixora/domain-trust-risk';
import type { AppEnvironment } from '@fixora/platform-config';
import type { Database, Transaction } from '@fixora/platform-database';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import type { ObjectStore } from '@fixora/platform-storage';
import { isRecord } from '@fixora/shared-types';

import type { StaffGrantChecks } from './feature-flags.js';

/**
 * The Diagnosis & AI composition of `fixora-api` (FIX-DIAG-002 decisions D-1, D-2, D-12, D-17): the
 * application over the request transaction, with the three ports implemented over the Customer &
 * Identity and Trust & Risk facades on the decision pool (ADR-0011 P1), and the object store when a
 * deployment composes one. One module per domain, so no composition module other than the bootstrap
 * reaches two domains' application entries (`ARCH_ROUTE_SINGLE_APPLICATION`).
 */

const MEDIA_CONSENT_TYPE = 'media_capture';
const AUDIO_CONSENT_TYPE = 'audio_narration';

function statusOf(
  view: Awaited<ReturnType<CustomerIdentityFacade['getEffectiveConsent']>>,
  type: string,
): 'GRANTED' | 'NOT_GRANTED' {
  const row = view.consents.find((consent) => consent.consentType === type);
  if (row === undefined) throw new Error('the effective consents hold no row for the type');
  if (row.status === 'GRANTED') return 'GRANTED';
  if (row.status === 'WITHDRAWN' || row.status === 'NOT_GRANTED') return 'NOT_GRANTED';
  throw new Error('the consent status is not one this adapter knows');
}

/** Over `getEffectiveConsent`; a missing row or an unknown status rejects, so the command fails closed. */
export function createMediaConsentAdapter(
  facade: Pick<CustomerIdentityFacade, 'getEffectiveConsent'>,
): MediaConsentPort {
  return Object.freeze({
    async readMediaConsent(userId: string) {
      const view = await facade.getEffectiveConsent(userId);
      return {
        mediaCapture: statusOf(view, MEDIA_CONSENT_TYPE),
        audioNarration: statusOf(view, AUDIO_CONSENT_TYPE),
      };
    },
  });
}

/** Over `evaluatePolicy` (a `kind: command` port on the S3 allowlist). */
export function createSafetyPolicyAdapter(
  facade: Pick<TrustRiskFacade, 'evaluatePolicy'>,
): SafetyPolicyPort {
  return Object.freeze({
    evaluateSafetyCheck: (request: Parameters<SafetyPolicyPort['evaluateSafetyCheck']>[0]) =>
      facade.evaluatePolicy({ ...request }),
  });
}

/** Over `getRetentionHolds`; a rejection propagates, which the caller reads as "held" (S6). */
export function createRetentionHoldAdapter(
  facade: Pick<TrustRiskFacade, 'getRetentionHolds'>,
): RetentionHoldPort {
  return Object.freeze({
    async isHeld(subject: Parameters<RetentionHoldPort['isHeld']>[0]) {
      return (await facade.getRetentionHolds({ subject })).held;
    },
  });
}

/**
 * FIX-DIAG-010 review items 2, 3: the booking's Diagnosis read, built by each composition on its
 * decision pool (ADR-0011 P1) and handed to `readBookingCase`.
 */
export { createDiagnosisBookingReader };

/**
 * FIX-DIAG-010 (A-52, plan D-3): over Supply's `listTradeCodes` (`ListTrades`) on the decision pool.
 * An answer that is not a list of strings rejects, so the command fails closed (ADR-0011 S6).
 */
export function createTradeCatalogAdapter(
  facade: Pick<MarketplaceSupplyFacade, 'listTradeCodes'>,
): TradeCatalogPort {
  return Object.freeze({
    async isKnownTrade(tradeCode: string) {
      const codes: unknown = await facade.listTradeCodes();
      if (!Array.isArray(codes) || !codes.every((code) => typeof code === 'string')) {
        throw new Error('the trade list is not a list of codes');
      }
      return codes.includes(tradeCode);
    },
  });
}

/**
 * Amendment A-57: over Customer & Identity's `getPropertyAccess` on the decision pool. An answer that is
 * not a list rejects, so the command fails closed (ADR-0011 S6).
 */
export function createDiagnosisPropertyAccessAdapter(
  facade: Pick<CustomerIdentityFacade, 'getPropertyAccess'>,
): PropertyAccessPort {
  return Object.freeze({
    async propertyIdsOfUser(userId: string) {
      const ids: unknown = (await facade.getPropertyAccess(userId)).propertyIds;
      if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) {
        throw new Error('the accessible properties are not a list of ids');
      }
      return ids;
    },
  });
}

/**
 * FIX-DIAG-011 review M-1 (plan D-20): the approval's staff-grant port over Customer & Identity's
 * `application.staffGrants.lockActiveStaffGrant` (FIX-PLAT-010 D-16), bound to the two rollout
 * permissions: the approver's `ai-rollout.decide`, the proposer's `ai-rollout.propose`. Diagnosis
 * reads no identity table (ADR-0012 R11).
 */
export function composeRolloutStaffGrants(staffGrants: StaffGrantChecks): AiRolloutStaffGrants {
  return Object.freeze({
    lockApproverGrant: (tx: Transaction, userId: string) =>
      staffGrants.lockActiveStaffGrant(tx, userId, AI_ROLLOUT_DECIDE.permission),
    proposerStillEligible: (tx: Transaction, userId: string) =>
      staffGrants.lockActiveStaffGrant(tx, userId, AI_ROLLOUT_PROPOSE.permission),
  });
}

export interface DiagnosisCompositionDependencies {
  readonly database: Database;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  readonly consent: MediaConsentPort;
  readonly safety: SafetyPolicyPort;
  readonly retentionHold: RetentionHoldPort;
  /** FIX-DIAG-010: Supply's trades for the reviewer's bookable trade (A-52). */
  readonly tradeCatalog: TradeCatalogPort;
  /** Amendment A-57: the homes a reviewer may access, for the independence of a review. */
  readonly propertyAccess: PropertyAccessPort;
  readonly environment: AppEnvironment;
  /** FIX-DIAG-011 review M-1: Customer & Identity's staff-grant check, for the rollout approval. */
  readonly staffGrants: StaffGrantChecks;
  /** The process outbox of the bootstrap (FIX-DIAG-004 D-8; one per process, FIX-HOME-004 H-2). */
  readonly outbox: Outbox;
  /** Composed only by a deployment that wires the `storage` section (D-17). */
  readonly objectStore?: ObjectStore;
  /**
   * The governed media limits of OD-W2-02 (FIX-VS-002 F-1), from the validated configuration.
   * Absent or `null` keeps the placeholder: uploads refuse with `DIAGNOSIS_MEDIA_LIMITS_NOT_SET`.
   */
  readonly mediaLimits?: MediaLimits | null;
  /** FIX-DIAG-013: only where a deployment names a provider; absent, no label is ever read. */
  readonly labelReading?: LabelReadingComposition;
}

/**
 * The options the production composition passes: no test-only clock, audit writer or actor
 * override, and the release gate on in production (D-12): the placeholder governance is refused
 * there.
 */
/**
 * OD-DIAG-003-01, the count only (founder decision, 2026-11-06, round 5 additions): a case may go
 * back for more evidence twice. Governed configuration, set here and not as a code default of the
 * domain; every environment uses it. The other half of the decision, how long a case may wait
 * (`maxWaitSeconds`), stays open and unset.
 */
export const GOVERNED_EVIDENCE_RETURNS = 2;

export function diagnosisApplicationOptions(
  deps: DiagnosisCompositionDependencies,
): DiagnosisApplicationOptions {
  return Object.freeze({
    database: deps.database,
    logger: deps.logger,
    telemetry: deps.telemetry,
    outbox: deps.outbox,
    consent: deps.consent,
    safety: deps.safety,
    retentionHold: deps.retentionHold,
    tradeCatalog: deps.tradeCatalog,
    propertyAccess: deps.propertyAccess,
    governance: Object.freeze({
      ...governanceWithEvidenceReturns(GOVERNED_EVIDENCE_RETURNS),
      mediaLimits: deps.mediaLimits ?? null,
    }),
    release: deps.environment === 'production',
    // FIX-DIAG-011 D-6: the AI rollout record of this environment
    environment: deps.environment,
    rolloutStaffGrants: composeRolloutStaffGrants(deps.staffGrants),
    ...(deps.objectStore === undefined ? {} : { objectStore: deps.objectStore }),
    ...(deps.labelReading === undefined ? {} : { labelReading: deps.labelReading }),
  });
}

export function composeDiagnosis(deps: DiagnosisCompositionDependencies): DiagnosisApplication {
  if (!isRecord(deps)) throw new TypeError('composeDiagnosis: deps must be an object');
  return createDiagnosisApplication(diagnosisApplicationOptions(deps));
}
