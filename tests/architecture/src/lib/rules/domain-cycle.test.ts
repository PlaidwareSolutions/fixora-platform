import { resolve } from 'node:path';

import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import {
  LIBRARY_PRESET,
  domainPackageJson,
  makeFixture,
  removeFixture,
  tsconfigJson,
} from '../test-support/fixture.js';
import { formatViolation } from '../violation.js';
import { domainCycleRule } from './domain-cycle.js';

const roots: string[] = [];
const run = (files: Parameters<typeof makeFixture>[0] = {}): string[] => {
  const root = makeFixture(files);
  roots.push(root);
  return domainCycleRule(scanWorkspace(root)).map(formatViolation);
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

const uses = (dir: string): string =>
  `import { ${dir} } from '@fixora/domain-${dir}';\nexport const uses = ${dir};\n`;

describe('ARCH_DOMAIN_CYCLE', () => {
  test('the clean fixture has no cycle', () => {
    expect(run()).toEqual([]);
  });

  test('a chain of public entry-point imports is not a cycle', () => {
    expect(
      run({
        'domains/alpha/src/application/commands/chain.ts': uses('beta'),
        'domains/beta/src/application/commands/chain.ts': uses('gamma'),
      }),
    ).toEqual([]);
  });

  test('two domains importing each other are a cycle, even through public entry points', () => {
    expect(
      run({
        'domains/alpha/src/application/commands/cycle.ts': uses('beta'),
        'domains/beta/src/application/queries/cycle.ts': uses('alpha'),
      }),
    ).toEqual([
      'ARCH_DOMAIN_CYCLE: domains form a dependency cycle: @fixora/domain-alpha, @fixora/domain-beta; edges: @fixora/domain-alpha -> @fixora/domain-beta (domains/alpha/src/application/commands/cycle.ts:1); @fixora/domain-beta -> @fixora/domain-alpha (domains/beta/src/application/queries/cycle.ts:1)',
    ]);
  });

  test('a three-domain cycle is one violation naming all members', () => {
    const [only, ...rest] = run({
      'domains/alpha/src/application/commands/cycle.ts': uses('beta'),
      'domains/beta/src/application/commands/cycle.ts': uses('gamma'),
      'domains/gamma/src/application/commands/cycle.ts': uses('alpha'),
    });
    expect(rest).toEqual([]);
    expect(only).toMatch(
      /^ARCH_DOMAIN_CYCLE: domains form a dependency cycle: @fixora\/domain-alpha, @fixora\/domain-beta, @fixora\/domain-gamma; edges: /,
    );
  });

  test('a package.json dependency on another domain is an edge too', () => {
    expect(
      run({
        'domains/alpha/package.json': domainPackageJson('alpha', {
          dependencies: { '@fixora/domain-beta': 'workspace:*' },
        }),
        'domains/beta/src/application/queries/cycle.ts': uses('alpha'),
      }),
    ).toEqual([
      'ARCH_DOMAIN_CYCLE: domains form a dependency cycle: @fixora/domain-alpha, @fixora/domain-beta; edges: @fixora/domain-beta -> @fixora/domain-alpha (domains/beta/src/application/queries/cycle.ts:1); @fixora/domain-alpha -> @fixora/domain-beta (domains/alpha/package.json)',
    ]);
  });

  // FIX-HOME-006 D9 (ADR-0011 S4 and Verification): the declared port graph -----------------------

  const ports = (...items: (readonly [port: string, provider: string])[]): string =>
    `domain: fixture\nports:\n${items
      .map(
        ([port, provider]) =>
          `  - port: ${port}\n    provider: ${provider}\n    operation: GetFixture\n    kind: query\n`,
      )
      .join('')}`;

  test('a declared port is an edge: a port and an import back form a cycle', () => {
    const [only, ...rest] = run({
      'domains/alpha/manifest.yaml': ports(['BetaFact', 'beta']),
      'domains/beta/src/application/queries/cycle.ts': uses('alpha'),
    });
    expect(rest).toEqual([]);
    expect(only).toBe(
      'ARCH_DOMAIN_CYCLE: domains form a dependency cycle: @fixora/domain-alpha, @fixora/domain-beta; edges: @fixora/domain-beta -> @fixora/domain-alpha (domains/beta/src/application/queries/cycle.ts:1); @fixora/domain-alpha -> @fixora/domain-beta (domains/alpha/manifest.yaml port BetaFact)',
    );
  });

  test('ports alone can close a cycle; a chain of ports cannot', () => {
    expect(
      run({
        'domains/alpha/manifest.yaml': ports(['BetaFact', 'beta']),
        'domains/beta/manifest.yaml': ports(['GammaFact', 'gamma']),
      }),
    ).toEqual([]);
    const [only, ...rest] = run({
      'domains/alpha/manifest.yaml': ports(['BetaFact', 'beta']),
      'domains/beta/manifest.yaml': ports(['GammaFact', 'gamma']),
      'domains/gamma/manifest.yaml': ports(['AlphaFact', 'alpha']),
    });
    expect(rest).toEqual([]);
    expect(only).toMatch(
      /^ARCH_DOMAIN_CYCLE: domains form a dependency cycle: @fixora\/domain-alpha, @fixora\/domain-beta, @fixora\/domain-gamma; edges: .*port BetaFact.*port GammaFact.*port AlphaFact/,
    );
  });

  test('Trust & Risk declares no ports (S4): any port it declares is refused, cycle or not', () => {
    expect(
      run({
        'domains/trust-risk/package.json': domainPackageJson('trust-risk'),
        'domains/trust-risk/tsconfig.json': tsconfigJson(LIBRARY_PRESET),
        'domains/trust-risk/src/contracts/public.ts': "export const risk = 'risk';\n",
        'domains/trust-risk/src/contracts/events.ts': "export const riskEvent = 'RISK_EVENT';\n",
        'domains/trust-risk/manifest.yaml': ports(['AlphaFact', 'alpha']),
      }),
    ).toEqual([
      'ARCH_DOMAIN_CYCLE [domains/trust-risk/manifest.yaml]: @fixora/domain-trust-risk declares port AlphaFact, but Trust & Risk declares no ports (ADR-0011 S4): the caller or the route passes the facts it needs',
    ]);
  });

  test('the committed manifests declare an acyclic port graph, and Trust & Risk declares none of its own', () => {
    const workspace = scanWorkspace(resolve(import.meta.dirname, '..', '..', '..', '..', '..'));
    const declared = workspace.packages
      .filter((pkg) => pkg.kind === 'domain')
      .flatMap((pkg) =>
        pkg.declaredPorts.map((port) => `${pkg.dir} ${port.port} ${port.provider}`),
      );
    // FIX-ID-004 D11 adds Customer & Identity's RetentionHolds query port on Trust & Risk;
    // FIX-DIAG-010 adds Diagnosis's TradeCatalog query port on Marketplace Supply;
    // FIX-TECH-020 adds Fulfillment's RegionTimeZone query port on Home Intelligence;
    // FIX-COM-002 adds Commerce's six (plan D-25): none points back at Commerce
    // FIX-COM-005 box 4 adds the two reads of a job's records; none points back at Commerce
    // G-COM-004-3 declares its two payout reads of Trust & Risk (the risk hold, the open claims)
    expect(declared).toEqual([
      'domains/commerce ApprovedScope service-execution',
      'domains/commerce PaymentPayer marketplace-fulfillment',
      'domains/commerce PaymentPayee marketplace-supply',
      'domains/commerce ConfirmerMemberships customer-identity',
      'domains/commerce CommercePolicy trust-risk',
      'domains/commerce DecidedPolicyValues trust-risk',
      'domains/commerce PayoutRisk trust-risk',
      'domains/commerce WorkOrderClaims trust-risk',
      'domains/commerce WorkRecords service-execution',
      'domains/commerce WorkVisits marketplace-fulfillment',
      'domains/customer-identity RetentionHolds trust-risk',
      'domains/diagnosis-ai MediaConsent customer-identity',
      'domains/diagnosis-ai SafetyPolicy trust-risk',
      'domains/diagnosis-ai RetentionHold trust-risk',
      'domains/diagnosis-ai TradeCatalog marketplace-supply',
      'domains/diagnosis-ai PropertyAccess customer-identity',
      // FIX-ENG-002 D-5: Engagement's ContactFacts query port on Customer & Identity
      'domains/engagement ContactFacts customer-identity',
      // FIX-ENG-004 D-7: the one person a notice is for, from the record's owner
      'domains/engagement DiagnosticCaseOwner diagnosis-ai',
      'domains/engagement ServiceRequestParties marketplace-fulfillment',
      // G-ID-009-4 part 2: the notice of a question only for a requester who still has the home; the same
      // direction as ContactFacts (Customer & Identity declares no port on Engagement)
      'domains/engagement RequesterHomes customer-identity',
      // FIX-CON-013 Part 3: who administers a company now; the same direction as ContactFacts
      'domains/engagement CompanyAdministrators customer-identity',
      'domains/engagement WorkOrderRequest service-execution',
      // FIX-ENG-006 D-10: the verified address at an email hand-off (Customer & Identity's query port)
      'domains/engagement DeliveryAddress customer-identity',
      // FIX-ENG-007 D-4 step 5: the promotional contact policy (Trust & Risk declares none back)
      'domains/engagement PromotionalContactPolicy trust-risk',
      // FIX-ENG-007 D-11: the forwarded opt-out (Customer & Identity declares no port on Engagement)
      'domains/engagement MarketingOptOut customer-identity',
      // FIX-GROW-002: Growth's campaign-approval ports, in manifest order; none points back at Growth
      'domains/growth MarketingContact customer-identity',
      'domains/growth PropertyServiceRegion home-intelligence',
      'domains/growth ServiceRegionStatus home-intelligence',
      'domains/growth FrequencyPolicy trust-risk',
      'domains/growth CampaignStaffGrants customer-identity',
      // FIX-VS-011 F-3, F-8: the home and requester of a completed job (Fulfillment declares none back)
      'domains/growth ServiceRequestProperty marketplace-fulfillment',
      'domains/home-intelligence WaitlistConsent customer-identity',
      // FIX-FUL-009 review M2: Fulfillment's ports (FIX-FUL-002's and the eligibility sources), in manifest order
      'domains/marketplace-fulfillment TradeCandidates marketplace-supply',
      'domains/marketplace-fulfillment TechnicianMatchingFacts marketplace-supply',
      'domains/marketplace-fulfillment TechnicianEligibility marketplace-supply',
      'domains/marketplace-fulfillment ComplianceRequirements trust-risk',
      'domains/marketplace-fulfillment EligibilityBlockState trust-risk',
      'domains/marketplace-fulfillment ServiceRegion home-intelligence',
      'domains/marketplace-fulfillment FulfillmentPolicy trust-risk',
      'domains/marketplace-fulfillment FulfillmentPolicyPreview trust-risk',
      'domains/marketplace-fulfillment DecidedPolicyValues trust-risk',
      'domains/marketplace-fulfillment TechnicianIdentity marketplace-supply',
      'domains/marketplace-fulfillment TechnicianAffiliation marketplace-supply',
      'domains/marketplace-fulfillment PropertyAccess customer-identity',
      'domains/marketplace-fulfillment RegionTimeZone home-intelligence',
      // G-FUL-002-1 step 1: the independence of the staff member who ends a visit, and the staff list
      'domains/marketplace-fulfillment JobPartyTechnicians marketplace-supply',
      'domains/marketplace-fulfillment JobPartyHomes customer-identity',
      'domains/marketplace-fulfillment JobPartyCompanies customer-identity',
      // the technicians staff can choose from for a request that waits for a person
      'domains/marketplace-fulfillment AreaTechnicians marketplace-supply',
      // OD-W4-09: the address of a job for its assigned technician, behind a switch
      'domains/marketplace-fulfillment ServiceAddress home-intelligence',
      // FIX-OPS-002 Part 2: the manual-action ports (ADR-0011 S3 manual-action amendment)
      'domains/operations DispatchTakeoverRequestRead marketplace-fulfillment',
      'domains/operations DispatchTakeover marketplace-fulfillment',
      'domains/operations RejectionPathConfirm service-execution',
      'domains/operations WorkOrderStaffClose service-execution',
      // FIX-SVC-004 review: Service Execution's ports (FIX-SVC-002's), in manifest order
      'domains/service-execution FulfillmentAssignment marketplace-fulfillment',
      'domains/service-execution FulfillmentRequestParties marketplace-fulfillment',
      'domains/service-execution TechnicianIdentity marketplace-supply',
      // FIX-SVC-005 review M1: the independence rule reads the work order's own technician row
      'domains/service-execution TechnicianAffiliation marketplace-supply',
      // OD-SVC-003-04 option D (founder round 25): the staff close refuses the request's household
      'domains/service-execution PropertyAccess customer-identity',
      'domains/service-execution CompletionEvidencePolicy trust-risk',
      'domains/service-execution DecidedPolicyValues trust-risk',
    ]);
    expect(domainCycleRule(workspace)).toEqual([]);
  });
});
