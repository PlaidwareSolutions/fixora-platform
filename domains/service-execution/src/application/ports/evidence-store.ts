import type { ObjectStore } from '@fixora/platform-storage';

/**
 * Work-order evidence storage (specification section 11 "Storage for evidence upload"; FIX-SVC-002
 * plan D-17; FIX-DATA-004). The store is the platform's private object store, composed only when the
 * environment sets the storage section; the limits are OD-SVC-001-01's, set per environment as
 * configuration and never in code. Either absent, no upload link is issued.
 */
export type EvidenceStore = ObjectStore;

export interface EvidenceLimits {
  readonly allowedContentTypes: readonly string[];
  readonly maxSizeBytes: number;
}
