import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { type AuditEventInput, recordAuditEvent } from '@fixora/platform-audit';
import type { Transaction } from '@fixora/platform-database';
import {
  type EventContracts,
  findRepositoryRoot,
  loadEventContracts,
} from '@fixora/platform-events';
import {
  type LogRecord,
  type MemorySink,
  type Telemetry,
  type TelemetryRecord,
  createLogger,
  createMemorySink,
  createTelemetry,
} from '@fixora/platform-observability';
import { type Outbox, createOutbox } from '@fixora/platform-outbox';

import { createActivatePolicyVersion } from './activate-policy-version.js';
import { createApprovePolicyVersion } from './approve-policy-version.js';
import { type AuditWriter, COMMAND_LOG_MESSAGE, type TestSystemActors } from './command-support.js';
import { createClearEligibilityBlock } from './clear-eligibility-block.js';
import { createCreateEligibilityBlock } from './create-eligibility-block.js';
import { createCreateManualOverride } from './create-manual-override.js';
import { createCreatePolicyVersion } from './create-policy-version.js';
import {
  createCloseClaim,
  createWithdrawClaim,
  createDecideClaim,
  createOpenClaim,
  createRecordClaimEvidence,
  createStartClaimRemediation,
  createSubmitClaimForReview,
} from './claim-commands.js';
import { createOpenIncident } from './open-incident.js';
import { createOpenComplaint } from './open-complaint.js';
import { createAdvanceComplaint } from './advance-complaint.js';
import { createPlaceRetentionHold } from './place-retention-hold.js';
import { createRecordRiskFinding } from './record-risk-finding.js';
import { createReleaseRetentionHold } from './release-retention-hold.js';
import { createRetirePolicyVersion } from './retire-policy-version.js';
import { createValidatePolicyVersion } from './validate-policy-version.js';
import type { PolicyVersionRepository } from '../../domain/aggregates/policy-version-repository.js';
import type { DeclaredPolicies } from '../../domain/value-objects/declared-policies.js';
import { createGetEffectivePolicy } from '../queries/get-effective-policy.js';
import { createGetEligibilityBlockSubject } from '../queries/get-eligibility-block-subject.js';
import { createGetEligibilityBlocks } from '../queries/get-eligibility-blocks.js';
import { createGetFraudSignals } from '../queries/get-fraud-signals.js';
import { createGetClaim } from '../queries/get-claim.js';
import { createGetIncident } from '../queries/get-incident.js';
import { createListClaims } from '../queries/list-claims.js';
import { createListIncidents } from '../queries/list-incidents.js';
import { createGetComplaint } from '../queries/get-complaint.js';
import { createListComplaints } from '../queries/list-complaints.js';
import { createGetOverrideHistory } from '../queries/get-override-history.js';
import { createGetPolicyDecision } from '../queries/get-policy-decision.js';
import { createGetRetentionHolds } from '../queries/get-retention-holds.js';
import { createListPolicies } from '../queries/list-policies.js';
import { createListPolicyVersions } from '../queries/list-policy-versions.js';
import { createListRiskQueue } from '../queries/list-risk-queue.js';
import { createPreviewPolicy } from '../queries/preview-policy.js';

/**
 * Support of the FIX-RISK-002 command and query tests (unit and integration): every administrator
 * operation built over one memory log sink and one memory telemetry exporter, with optional
 * test-only injections (a capturing or failing audit writer, a fault-injecting version repository,
 * the test system-actor registry, a fixed clock). Test-only: excluded from the build, it imports
 * neither the test runner nor a database.
 */

const IDENTITY = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;

export interface Observed {
  readonly sink: MemorySink;
  readonly records: TelemetryRecord[];
  readonly logger: ReturnType<typeof createLogger>;
  readonly telemetry: Telemetry;
  /** The `trust_risk.command` lines written so far. */
  commandLines(): readonly LogRecord[];
  /** The recordings of the named counter, as `label=value` joined by `/`, in label order. */
  counts(name: string): readonly string[];
  clear(): void;
}

export function observed(): Observed {
  const sink = createMemorySink();
  const records: TelemetryRecord[] = [];
  const logger = createLogger({ identity: IDENTITY, sink, level: 'debug' });
  const telemetry = createTelemetry({
    identity: IDENTITY,
    exporter: { export: (record) => void records.push(record) },
  });
  return {
    sink,
    records,
    logger,
    telemetry,
    commandLines: () => sink.records.filter((record) => record.message === COMMAND_LOG_MESSAGE),
    counts: (name) =>
      records.flatMap((record) =>
        record.kind === 'metric' && record.name === name
          ? [
              Object.entries(record.labels)
                .map(([key, value]) => `${key}=${value}`)
                .join('/'),
            ]
          : [],
      ),
    clear: () => {
      sink.clear();
      records.length = 0;
    },
  };
}

/**
 * The actors of every audit row written through `journalingAudit`, by resource id: the integration
 * suites read a resource's rows back through `@fixora/platform-audit/testing`, which reads by actor
 * (a domain names no `platform` table in its own SQL, `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE`).
 */
export const AUDIT_JOURNAL = new Map<string, Set<string>>();

/** Notes that `actorId` may have written an audit row about `resourceId`. */
export function noteAuditActor(resourceId: string, actorId: string): void {
  const actors = AUDIT_JOURNAL.get(resourceId) ?? new Set<string>();
  actors.add(actorId);
  AUDIT_JOURNAL.set(resourceId, actors);
}

/** `recordAuditEvent`, noting the row's resource and actor first; the default writer of `operations`. */
export function journalingAudit(tx: Transaction, input: AuditEventInput): Promise<unknown> {
  if (input.resource !== undefined) noteAuditActor(input.resource.id, input.actor.id);
  return recordAuditEvent(tx, input);
}

let contracts: EventContracts | undefined;

/** The repository's event contracts, loaded once (`contracts/events`). */
export function repositoryEventContracts(): EventContracts {
  if (contracts === undefined) {
    const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
    if (root === undefined) throw new Error('no repository root above the test support');
    contracts = loadEventContracts({ repositoryRoot: root });
  }
  return contracts;
}

/** The production outbox over the repository's event contracts (FIX-RISK-004 D4). */
export function repositoryOutbox(): Outbox {
  return createOutbox({ contracts: repositoryEventContracts() });
}

export interface OperationOptions {
  readonly declared: DeclaredPolicies;
  /** The outbox of the two event-publishing commands; the repository's real one by default. */
  readonly outbox?: Outbox;
  /** The audit writer; `journalingAudit` (the real `recordAuditEvent`) by default. */
  readonly audit?: AuditWriter;
  readonly versions?: PolicyVersionRepository;
  readonly systemActors?: TestSystemActors;
  readonly clock?: () => Date;
}

/** Every administrator command and query of FIX-RISK-002, over `observability`. */
export function operations(observability: Observed, options: OperationOptions) {
  const base = {
    logger: observability.logger,
    telemetry: observability.telemetry,
    audit: options.audit ?? journalingAudit,
    ...(options.systemActors === undefined ? {} : { systemActors: options.systemActors }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
  };
  const policy = {
    ...base,
    declared: options.declared,
    ...(options.versions === undefined ? {} : { versions: options.versions }),
  };
  const publishing = { ...policy, outbox: options.outbox ?? repositoryOutbox() };
  return {
    create: createCreatePolicyVersion(policy),
    validate: createValidatePolicyVersion(policy),
    approve: createApprovePolicyVersion(policy),
    activate: createActivatePolicyVersion(publishing),
    retire: createRetirePolicyVersion(publishing),
    place: createPlaceRetentionHold(base),
    release: createReleaseRetentionHold(base),
    getEffective: createGetEffectivePolicy(base),
    getDecision: createGetPolicyDecision(base),
    listPolicies: createListPolicies({ ...base, declared: options.declared }),
    listVersions: createListPolicyVersions(base),
    // FIX-RISK-014 D-9: the preview now declares the permission of its staff route
    preview: createPreviewPolicy({ ...base, declared: options.declared }),
    getHolds: createGetRetentionHolds(base),
    // FIX-RISK-006: the finding command (over the repository's real outbox) and the risk queue
    recordFinding: createRecordRiskFinding({
      ...base,
      outbox: options.outbox ?? repositoryOutbox(),
    }),
    listRiskQueue: createListRiskQueue(base),
    // FIX-RISK-010: the block commands (over the repository's real outbox) and the staff read
    createBlock: createCreateEligibilityBlock({
      ...base,
      outbox: options.outbox ?? repositoryOutbox(),
    }),
    clearBlock: createClearEligibilityBlock({
      ...base,
      outbox: options.outbox ?? repositoryOutbox(),
    }),
    getBlocks: createGetEligibilityBlocks(base),
    // FIX-RISK-012: the governed override, its history read and the subject read of the route
    createOverride: createCreateManualOverride({
      ...base,
      outbox: options.outbox ?? repositoryOutbox(),
    }),
    getOverrides: createGetOverrideHistory(base),
    getBlockSubject: createGetEligibilityBlockSubject(base),
    // FIX-RISK-007: the incident command (over the repository's real outbox) and the two staff reads
    openIncident: createOpenIncident({
      ...base,
      outbox: options.outbox ?? repositoryOutbox(),
    }),
    getIncident: createGetIncident(base),
    listIncidents: createListIncidents(base),
    // FIX-RISK-008: the complaint commands (over the repository's real outbox) and the two reads
    openComplaint: createOpenComplaint({ ...base, outbox: options.outbox ?? repositoryOutbox() }),
    triageComplaint: createAdvanceComplaint('triage', {
      ...base,
      outbox: options.outbox ?? repositoryOutbox(),
    }),
    investigateComplaint: createAdvanceComplaint('investigate', {
      ...base,
      outbox: options.outbox ?? repositoryOutbox(),
    }),
    proposeComplaintResolution: createAdvanceComplaint('propose-resolution', {
      ...base,
      outbox: options.outbox ?? repositoryOutbox(),
    }),
    resolveComplaint: createAdvanceComplaint('resolve', {
      ...base,
      outbox: options.outbox ?? repositoryOutbox(),
    }),
    closeComplaint: createAdvanceComplaint('close', {
      ...base,
      outbox: options.outbox ?? repositoryOutbox(),
    }),
    getComplaint: createGetComplaint(base),
    listComplaints: createListComplaints(base),
    // FIX-RISK-011: the staff read of fraud signals
    getFraudSignals: createGetFraudSignals(base),
    // FIX-RISK-009: the six claim commands (over the repository's real outbox) and the two reads
    openClaim: createOpenClaim({ ...base, outbox: options.outbox ?? repositoryOutbox() }),
    recordClaimEvidence: createRecordClaimEvidence({
      ...base,
      outbox: options.outbox ?? repositoryOutbox(),
    }),
    submitClaimForReview: createSubmitClaimForReview({
      ...base,
      outbox: options.outbox ?? repositoryOutbox(),
    }),
    decideClaim: createDecideClaim({ ...base, outbox: options.outbox ?? repositoryOutbox() }),
    startClaimRemediation: createStartClaimRemediation({
      ...base,
      outbox: options.outbox ?? repositoryOutbox(),
    }),
    closeClaim: createCloseClaim({ ...base, outbox: options.outbox ?? repositoryOutbox() }),
    withdrawClaim: createWithdrawClaim({ ...base, outbox: options.outbox ?? repositoryOutbox() }),
    getClaim: createGetClaim(base),
    listClaims: createListClaims(base),
  };
}

export type Operations = ReturnType<typeof operations>;
