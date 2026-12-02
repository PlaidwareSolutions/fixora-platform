import type { SecretValue } from '@fixora/platform-config';

import type { PortCall } from '../media/ports.js';

/**
 * The AI provider port of the orchestrator (FIX-DIAG-007 plan D-6; Initial Deployment Specification
 * section 42, `MultimodalReasoningProvider`; founder option A: one multimodal provider). The
 * orchestrator knows only this; the only implementation is a scripted fake, and a vendor SDK would
 * sit behind a real adapter (Part 2, OD-W2-01, an Accepted AI provider ADR).
 *
 * What crosses the port is private: a read link is a bearer credential (a `SecretValue`), a
 * transcript and an answer are personal data. None is ever logged, evented or put in an error.
 */

export interface AnalysisEvidence {
  readonly assetId: string;
  readonly contentType: string;
  /** A short-lived signed read link for the private object. */
  readonly readUrl: SecretValue;
  /** A frame or audio track extracted from an uploaded object (FIX-DIAG-006). */
  readonly derived: boolean;
}

/** The registered versions an analysis runs as (invariant 2; FIX-DIAG-011: the active rollout). */
export interface AnalysisVersions {
  readonly modelVersionId: string;
  readonly promptVersionId: string;
  readonly ruleVersionId: string;
}

export interface AnalysisRequest {
  readonly caseId: string;
  /**
   * FIX-DIAG-011 (plan D-17): the versions of the active rollout, read just before the send. The
   * real adapter refuses a request without them (nothing is sent); the scripted fake ignores them.
   */
  readonly versions?: AnalysisVersions;
  /** The property-context version the case was opened against. */
  readonly propertyContextVersion: number;
  readonly evidence: readonly AnalysisEvidence[];
  readonly transcripts: readonly { readonly assetId: string; readonly text: string }[];
  readonly intakeAnswers: readonly { readonly questionKey: string; readonly answer: unknown }[];
}

/** What a provider hands back: the versioned envelope around the structured output it produced. */
export interface ProviderAnswer {
  /** The version of the output schema this answer follows; `STRUCTURED_OUTPUT_VERSION` is accepted. */
  readonly schemaVersion: number;
  /** `unknown` until `RecordAIAnalysis` validates it; never trusted before. */
  readonly output: unknown;
  /** Units the provider reports using. */
  readonly usage?: { readonly inputUnits: number; readonly outputUnits: number };
  /**
   * The cost of the call in whole micro-US-dollars, computed by the adapter from its committed,
   * sourced price list (Part 2, plan P2-3; OD-W2-12). Absent when the provider reported no usage or
   * has no price list (the scripted fake): an unpriced call is counted as unpriced, never as free.
   */
  readonly costMicroUsd?: number;
}

export interface MultimodalReasoningProvider {
  /** Must stop when `call.signal` aborts. A rejection is a provider error; an abort is a timeout. */
  analyze(request: AnalysisRequest, call: PortCall): Promise<ProviderAnswer>;
}

/**
 * FIX-DIAG-011 (plan D-17): where the orchestrator reads the versions a send runs as, just before
 * each analysis. `undefined` (none active, or a set the composed adapter does not run) and a
 * rejection both stop the send: nothing leaves the process and a person reviews the case.
 */
export interface AnalysisVersionSource {
  read(): Promise<AnalysisVersions | undefined>;
}

/**
 * Whether the household still consents to what is about to be sent (FIX-DIAG-007 Part 2, AC-P2-05).
 * It is the Diagnosis domain's own consent port (`MediaConsentPort`), implemented by the composition
 * over Customer & Identity, read at the moment of each send and never cached.
 */
export type { MediaConsentPort as SendConsentPort } from '@fixora/domain-diagnosis-ai/application';
