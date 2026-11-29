import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { NOOP_TELEMETRY, createLogger, createMemorySink } from '@fixora/platform-observability';
import type { Database } from '@fixora/platform-database';
import { describe, expect, test } from 'vitest';

import * as application from './application.js';

/**
 * FIX-SUP-002 AC "every command of section 7 and query of section 8 exists or is recorded as
 * deferred with its reason": the manifest's names are mapped to the application's functions, and a
 * deferral is named here with the reason the plan gives.
 */

const COMMANDS: Readonly<Record<string, readonly string[]>> = {
  CreateContractor: ['createContractor'],
  InviteTechnician: ['inviteTechnician'],
  CreateTechnicianProfile: ['createTechnicianProfile'],
  SubmitTechnicianProfile: ['submitTechnicianProfile'],
  SubmitCredential: ['submitCredential'],
  VerifyCredential: ['verifyCredential'],
  StartCredentialVerification: ['startCredentialVerification'],
  RejectCredential: ['rejectCredential'],
  RecordInsurance: ['recordInsurance'],
  RecordBackgroundCheck: ['recordBackgroundCheck'],
  AssignSkill: ['assignTechnicianSkills'],
  SetServiceZone: ['setServiceZones'],
  // FIX-SUP-006: the technician's own route runs the same command behind a self guard
  SetAvailability: ['setTechnicianAvailability', 'setMyAvailability'],
  ActivateTechnician: ['activateTechnician'],
  SuspendTechnician: ['suspendTechnician'],
  DeactivateTechnician: ['deactivateTechnician'],
  ConfirmOnboardingStep: ['confirmOnboardingStep'],
  ConfirmPaymentReadiness: ['confirmPaymentReadiness'],
  ApproveTechnician: ['approveTechnician'],
  RejectTechnician: ['rejectTechnician'],
  RequestCredentialEvidenceUpload: ['requestCredentialEvidenceUpload'],
  ConfirmCredentialEvidenceUpload: ['confirmCredentialEvidenceUpload'],
  UpdateContractorProfile: ['updateContractorProfile'],
  AcceptContractorAgreement: ['acceptContractorAgreement'],
  // FIX-SUP-006
  CreateTrade: ['createTrade'],
  CreateSkill: ['createSkill'],
  ReviseTechnicianSkills: ['reviseTechnicianSkills'],
  // FIX-SUP-007 (OD-W8-23 A)
  RetireTrade: ['retireTrade'],
  RetireSkill: ['retireSkill'],
};

const QUERIES: Readonly<Record<string, string>> = {
  GetTechnician: 'getTechnician',
  GetContractor: 'getContractor',
  GetTechnicianEligibility: 'getTechnicianEligibility',
  GetTechnicianSkills: 'getTechnicianSkills',
  GetAvailability: 'getAvailability',
  GetCredentialStatus: 'getCredentialStatus',
  GetServiceZones: 'getServiceZones',
  GetMyTechnician: 'getMyTechnician',
  ListClaimableTechnicians: 'listClaimableTechnicians',
  ListTechnicians: 'listTechnicians',
  ListContractorCredentials: 'listContractorCredentials',
  ListTrades: 'listTrades',
  ListTradesWithSkills: 'listTradesWithSkills',
  GetContractorAgreement: 'getContractorAgreement',
  // FIX-TECH-014
  GetMyCredentialStatus: 'getMyCredentialStatus',
  // FIX-SUP-007: the reviewer's reads (the second is TechnicianActivationReviewProjection's read model)
  GetCredentialEvidence: 'getCredentialEvidence',
  ListTechnicianActivationReview: 'listTechnicianActivationReview',
};

/** Deferred, each with its reason (plan section 2). */
const DEFERRED_QUERIES: Readonly<Record<string, string>> = {
  ListEligibleTechnicians:
    'its caller is Fulfillment (FIX-FUL, Wave 4) and it needs an active policy and the block feed (FIX-RISK-010)',
};

function manifestNames(section: 'commands' | 'queries'): string[] {
  const manifest = readFileSync(
    fileURLToPath(new URL('../../manifest.yaml', import.meta.url)),
    'utf8',
  );
  const block =
    manifest.split(`  ${section}:\n`)[1]?.split(/\n\s{2}[a-z]|\n[a-z]|\n\s{2}#/)[0] ?? '';
  return [...block.matchAll(/^\s+- (\w+)$/gm)].map((match) => match[1] ?? '');
}

const stubDatabase = {
  transaction: () => Promise.reject(new Error('stub')),
} as unknown as Database;

function build() {
  const refuse = () => Promise.reject(new Error('stub'));
  return application.createSupplyApplication({
    database: stubDatabase,
    logger: createLogger({
      identity: { service_name: 'fixora-api', service_version: 't', environment: 'development' },
      sink: createMemorySink(),
    }),
    telemetry: NOOP_TELEMETRY,
    deciderScope: { contractorIdsOf: refuse },
    stepGate: { evaluate: refuse },
    requirements: { requirementsFor: refuse },
    blocks: { blockStateOf: refuse },
    serviceArea: { coverageOf: refuse },
    backgroundCheck: application.refusingBackgroundCheckPort,
    outbox: { append: refuse },
  });
}

describe('FIX-SUP-002 application contract', () => {
  test('every command of section 7 maps to functions that exist', () => {
    const app = build();
    expect(manifestNames('commands').sort()).toEqual(Object.keys(COMMANDS).sort());
    for (const [name, functions] of Object.entries(COMMANDS)) {
      for (const fn of functions) {
        expect(
          typeof (app.commands as unknown as Record<string, unknown>)[fn],
          `${name}: ${fn}`,
        ).toBe('function');
      }
    }
  });

  test('every query of section 8 exists or is deferred with its reason', () => {
    const app = build();
    const names = manifestNames('queries').sort();
    expect(names).toEqual([...Object.keys(QUERIES), ...Object.keys(DEFERRED_QUERIES)].sort());
    for (const [name, fn] of Object.entries(QUERIES)) {
      expect(typeof (app.queries as unknown as Record<string, unknown>)[fn], name).toBe('function');
    }
    for (const reason of Object.values(DEFERRED_QUERIES)) expect(reason.length).toBeGreaterThan(20);
  });

  test('the staff decisions are platform-typed and the rest organization-typed (H-3), 34 keys, none repeated', () => {
    const permissions = application.SUPPLY_PERMISSIONS;
    // FIX-SUP-006: 26 to 31 (trade.manage, technician.skills.revise, technician.availability.override
    // and the two self availability keys); FIX-CON-009: 32 (contractor.job-report.read, organization-typed);
    // FIX-TECH-014: 33 (technician.self.credentials.read); FIX-SUP-007: 34 (credential.review.read, staff)
    expect(permissions).toHaveLength(34);
    expect(new Set(permissions.map((p) => p.permission.key)).size).toBe(34);
    const platform = permissions
      .filter((p) => p.resourceType === null)
      .map((p) => p.permission.key);
    expect(platform.sort()).toEqual(
      [
        'background-check.record',
        'contractor.create',
        'credential.reject',
        'credential.review.read',
        'credential.verify',
        'technician.activate',
        'technician.approve',
        'technician.payment-readiness.confirm',
        'technician.reject',
        'technician.step.confirm',
        'technician.suspend',
        'technician.skills.revise',
        'technician.availability.override',
        'trade.manage',
      ].sort(),
    );
    for (const permission of permissions) {
      expect(permission.permission.owner).toBe('marketplace-supply');
    }
  });

  test('the entry exports no repository, row or SQL', () => {
    for (const name of Object.keys(application)) {
      expect(name).not.toMatch(/Repository|Row\b|Sql|Pool/i);
    }
  });

  test('the application refuses a missing port at construction', () => {
    expect(() =>
      application.createSupplyApplication({
        database: stubDatabase,
        logger: createLogger({
          identity: {
            service_name: 'fixora-api',
            service_version: 't',
            environment: 'development',
          },
          sink: createMemorySink(),
        }),
        telemetry: NOOP_TELEMETRY,
      } as never),
    ).toThrow(TypeError);
  });
});

describe('FIX-SUP-004 application contract', () => {
  test('the application requires an outbox: an optional one would let a composition drop events silently', () => {
    const refuse = () => Promise.reject(new Error('stub'));
    expect(() =>
      application.createSupplyApplication({
        database: stubDatabase,
        logger: createLogger({
          identity: {
            service_name: 'fixora-api',
            service_version: 't',
            environment: 'development',
          },
          sink: createMemorySink(),
        }),
        telemetry: NOOP_TELEMETRY,
        deciderScope: { contractorIdsOf: refuse },
        stepGate: { evaluate: refuse },
        requirements: { requirementsFor: refuse },
        blocks: { blockStateOf: refuse },
        serviceArea: { coverageOf: refuse },
        backgroundCheck: application.refusingBackgroundCheckPort,
      } as unknown as Parameters<typeof application.createSupplyApplication>[0]),
    ).toThrow(TypeError);
  });

  test('the worker side exposes the five consumers (FIX-RISK-009 D-13 adds supply.claim-opened, G-SUP-DEL-1 the held report), the three jobs and the retention operation', () => {
    const refuse = () => Promise.reject(new Error('stub'));
    const worker = application.createSupplyWorker({
      database: stubDatabase,
      logger: createLogger({
        identity: {
          service_name: 'fixora-worker',
          service_version: 't',
          environment: 'development',
        },
        sink: createMemorySink(),
      }),
      telemetry: NOOP_TELEMETRY,
      outbox: { append: refuse },
      requirements: application.NO_REQUIREMENTS,
      blocks: application.UNKNOWN_BLOCK_STATE,
      serviceArea: application.UNKNOWN_SERVICE_AREA,
      expiration: { intervalMs: 3_600_000, runBoundMs: 600_000, warningWindowMs: null },
      recalculation: { intervalMs: 300_000, runBoundMs: 240_000 },
    });
    expect(worker.consumers.map((consumer) => consumer.name)).toEqual([
      'supply.policy-version-activated',
      'supply.eligibility-block-created',
      'supply.eligibility-block-cleared',
      'supply.claim-opened',
      // G-SUP-DEL-1: the held report of the account-deletion run
      'marketplace-supply.erasure-held-report',
    ]);
    expect(
      [
        worker.credentialExpirationScan,
        worker.insuranceExpirationScan,
        worker.eligibilityRecalculationJob,
      ].map((job) => job.name),
    ).toEqual([
      'supply-credential-expiration-scan',
      'supply-insurance-expiration-scan',
      'supply-eligibility-recalculation',
    ]);
    expect(typeof application.SUPPLY_AGGREGATE_OPERATION_RETENTION.expire).toBe('function');
  });

  test('the fail-closed placeholders answer unknown, never a pass', async () => {
    expect(
      await application.NO_REQUIREMENTS.requirementsFor({ technicianId: 'a', contractorId: 'b' }),
    ).toBeNull();
    expect(
      await application.UNKNOWN_BLOCK_STATE.blockStateOf({ technicianId: 'a', contractorId: 'b' }),
    ).toBe('UNKNOWN');
    expect(await application.UNKNOWN_SERVICE_AREA.coverageOf(['r'])).toBe('UNKNOWN');
  });

  test('a scan refuses a warning window that is not null or a positive whole number', () => {
    const refuse = () => Promise.reject(new Error('stub'));
    const make = (warningWindowMs: number | null) =>
      application.createSupplyWorker({
        database: stubDatabase,
        logger: createLogger({
          identity: {
            service_name: 'fixora-worker',
            service_version: 't',
            environment: 'development',
          },
          sink: createMemorySink(),
        }),
        telemetry: NOOP_TELEMETRY,
        outbox: { append: refuse },
        requirements: application.NO_REQUIREMENTS,
        blocks: application.UNKNOWN_BLOCK_STATE,
        serviceArea: application.UNKNOWN_SERVICE_AREA,
        expiration: { intervalMs: 3_600_000, runBoundMs: 600_000, warningWindowMs },
        recalculation: { intervalMs: 300_000, runBoundMs: 240_000 },
      });
    expect(() => make(0)).toThrow(TypeError);
    expect(() => make(-1)).toThrow(TypeError);
    expect(() => make(1.5)).toThrow(TypeError);
    expect(() => make(86_400_000)).not.toThrow();
  });
});
