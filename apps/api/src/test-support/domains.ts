/**
 * Test support of `@fixora/api` (FIX-ID-002 decision D13): the domain compositions `apiRoutes`
 * takes, for the suites that read the composed route table (the contract test, the edge coverage
 * test, the route-table test) and never run a handler. The Customer & Identity application is
 * composed over a database whose every transaction rejects, so a handler that did run would fail
 * loudly instead of touching anything. Test-only: excluded from the build.
 */
import { createLocalStatusNotifier } from '@fixora/platform-realtime';
import { createCustomerIdentityApplication } from '@fixora/domain-customer-identity/application';
import {
  createDiagnosisApplication,
  type LabelReadingComposition,
} from '@fixora/domain-diagnosis-ai/application';
import { composeEcosystemApplication } from '@fixora/domain-ecosystem/application';
import { createHomeIntelligenceApplication } from '@fixora/domain-home-intelligence/application';
import {
  createSupplyApplication,
  refusingBackgroundCheckPort,
} from '@fixora/domain-marketplace-supply/application';
import {
  EVENT_COUNT_MINIMUM_GROUP_SIZE,
  MINIMUM_GROUP_SIZE,
  composeIntelligenceApplication,
} from '@fixora/domain-intelligence/application';
import { composeFulfillmentApplication } from '@fixora/domain-marketplace-fulfillment/application';
import {
  PENDING_TRANSITION_SINK,
  TECHNICIAN_WORK_ORDER_RECORD,
  composeServiceApplication,
} from '@fixora/domain-service-execution/application';
import {
  PENDING_TRANSITION_SINK as ENGAGEMENT_PENDING_SINK,
  composeEngagementApplication,
} from '@fixora/domain-engagement/application';
import {
  PENDING_TRANSITION_SINK as COMMERCE_PENDING_SINK,
  composeCommerceApplication,
} from '@fixora/domain-commerce/application';
import {
  ESCALATION_REASONS,
  composeOperationsApplication,
} from '@fixora/domain-operations/application';
import { composeGrowthApplication } from '@fixora/domain-growth/application';
import { createDeclaredPolicies } from '@fixora/domain-trust-risk';
import { createTrustRiskApplication } from '@fixora/domain-trust-risk/application';
import type { Database } from '@fixora/platform-database';
import { NOOP_TELEMETRY, createLogger, createMemorySink } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';

import { composeTechnicianBrief } from '../composition/technician-brief.js';
import { REFUSING_OVERRIDE_SCOPE } from '../composition/override-scope.js';
import { REFUSING_BLOCK_SUBJECT } from '../composition/block-subject.js';
import { REFUSING_HOLD_SUBJECT } from '../composition/hold-subject.js';
import { composeServiceHistoryText } from '../composition/service-history.js';
import { REFUSING_SOLE_HOLDER_QUERY } from '../composition/trust-risk.js';
import type { ApiDomains } from '../routes/index.js';
import { createScriptedLabelReader } from './label-reader.js';

const NO_DATABASE = Object.freeze({
  transaction: () => Promise.reject(new Error('the route-table stub runs no transaction')),
}) as unknown as Database;

// FIX-HOME-004 D5, FIX-ID-004 D6: the applications need an outbox; the stub's rejects like its database
const NO_OUTBOX = Object.freeze({
  append: () => Promise.reject(new Error('the route-table stub appends no event')),
}) as unknown as Outbox;

/** The Marketplace Supply routes over refusing ports and a refusing database (FIX-SUP-002). */
export function stubSupplyRoutes(): ApiDomains['supply'] {
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink: createMemorySink(),
  });
  const refuse = (what: string) => () =>
    Promise.reject(new Error(`the route-table stub reads no ${what}`));
  return Object.freeze({
    application: createSupplyApplication({
      database: NO_DATABASE,
      logger,
      outbox: NO_OUTBOX,
      telemetry: NOOP_TELEMETRY,
      deciderScope: { contractorIdsOf: refuse('scope') },
      stepGate: { evaluate: refuse('policy') },
      requirements: { requirementsFor: refuse('requirements') },
      blocks: { blockStateOf: refuse('block state') },
      serviceArea: { coverageOf: refuse('service area') },
      backgroundCheck: refusingBackgroundCheckPort,
    }),
    regionExists: refuse('region'),
    listServiceRegions: refuse('service regions'),
  });
}

/** The Marketplace Fulfillment routes over refusing facts and a refusing database (FIX-FUL-002). */
export function stubFulfillmentRoutes(): ApiDomains['fulfillment'] {
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink: createMemorySink(),
  });
  const refuse = (what: string) => () =>
    Promise.reject(new Error(`the route-table stub reads no ${what}`));
  return Object.freeze({
    application: composeFulfillmentApplication({
      logger,
      database: NO_DATABASE,
      outbox: NO_OUTBOX,
    }),
    diagnosisCase: refuse('case'),
    propertyArea: refuse('property'),
    contractorOfTechnician: refuse('technician'),
    contractorsOfUser: refuse('technician'),
    activeTechnicianIdsOfUser: refuse('technician'),
    workOfRequests: refuse('work order'),
    // the real composition over refusing queries: the declared errors are the real definitions
    technicianBrief: composeTechnicianBrief({
      diagnosis: {
        queries: {
          getTechnicianDiagnosticBrief: refuse('case'),
          getTechnicianBriefMedia: refuse('media'),
        },
      },
      home: {
        queries: {
          getPropertyContextForTechnician: refuse('property'),
          listEquipmentForTechnician: refuse('property'),
        },
      },
    }),
  });
}

/** The Service Execution routes over a refusing database and refusing facts (FIX-SVC-002). */
export function stubServiceExecutionRoutes(): ApiDomains['serviceExecution'] {
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink: createMemorySink(),
  });
  const refuse = (what: string) => () =>
    Promise.reject(new Error(`the route-table stub reads no ${what}`));
  return Object.freeze({
    // the route-table stub runs no command: the pending sink stands in for the outbox (FIX-SVC-004 D-4)
    application: composeServiceApplication({
      logger,
      database: NO_DATABASE,
      transitions: PENDING_TRANSITION_SINK,
    }),
    requestProperty: refuse('request'),
    contractorOfTechnician: refuse('technician'),
    contractorExists: refuse('contractor'),
    workOrderEquipmentIds: refuse('equipment'),
  });
}

/** FIX-ENG-002: the Engagement routes over a refusing database and no contact-facts port (fail closed). */
export function stubEngagementRoutes(): ApiDomains['engagement'] {
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink: createMemorySink(),
  });
  return Object.freeze({
    // the route-table stub runs no command: the pending sink stands in for the outbox (FIX-ENG-004 D-3)
    application: composeEngagementApplication({
      logger,
      database: NO_DATABASE,
      transitions: ENGAGEMENT_PENDING_SINK,
    }),
  });
}

/** FIX-COM-002: the Commerce routes over a refusing database, no provider and no ports (fail closed). */
export function stubCommerceRoutes(): NonNullable<ApiDomains['commerce']> {
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink: createMemorySink(),
  });
  return Object.freeze({
    // FIX-COM-004 D-13: the stub passes the test-only pending sink explicitly (no provider, no outbox)
    application: composeCommerceApplication({
      logger,
      database: NO_DATABASE,
      transitions: COMMERCE_PENDING_SINK,
    }),
  });
}

/** FIX-OPS-002: the Operations routes over a refusing database and no escalation reason (fail closed). */
export function stubOperationsRoutes(): ApiDomains['operations'] {
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink: createMemorySink(),
  });
  return Object.freeze({
    application: composeOperationsApplication({
      logger,
      database: NO_DATABASE,
      escalationReasons: ESCALATION_REASONS,
      outbox: NO_OUTBOX,
    }),
  });
}

/** FIX-INT-002: the Intelligence routes over a refusing database, no minimum group size (OD-W9-15). */
export function stubIntelligenceRoutes(): ApiDomains['intelligence'] {
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink: createMemorySink(),
  });
  return Object.freeze({
    application: composeIntelligenceApplication({
      logger,
      database: NO_DATABASE,
      minimumGroupSize: MINIMUM_GROUP_SIZE,
      eventCountMinimumGroupSize: EVENT_COUNT_MINIMUM_GROUP_SIZE,
    }),
  });
}

/** FIX-GROW-002: the Growth routes over a refusing database and ports that answer nothing. */
/** FIX-MGMT-008 Part 2: the route-table stub reads and writes no business setting. */
export function stubBusinessSettings(): ApiDomains['businessSettings'] {
  const refused = () => Promise.reject(new Error('the route-table stub has no business setting'));
  return Object.freeze({
    list: refused,
    supportContact: refused,
    commands: Object.freeze({
      draft: refused,
      validate: refused,
      approve: refused,
      activate: refused,
      decline: refused,
    }),
  });
}

export function stubGrowthRoutes(): ApiDomains['growth'] {
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink: createMemorySink(),
  });
  const refuse = () => Promise.reject(new Error('the route-table stub reads no fact'));
  return Object.freeze({
    application: composeGrowthApplication({
      logger,
      database: NO_DATABASE,
      outbox: NO_OUTBOX,
      ports: {
        contact: { readMarketingContact: refuse },
        region: { readPropertyRegion: refuse },
        frequency: { evaluateFrequency: refuse },
        staffGrants: { lockApproverGrant: refuse, proposerStillEligible: refuse },
      },
    }),
  });
}

/** FIX-ECO-002: the Ecosystem routes over a refusing database, no adapter and no resolver (fail closed). */
export function stubEcosystemRoutes(): ApiDomains['ecosystem'] {
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink: createMemorySink(),
  });
  return Object.freeze({
    application: composeEcosystemApplication({
      logger,
      database: NO_DATABASE,
      outbox: NO_OUTBOX,
    }),
  });
}

/**
 * FIX-DIAG-013: a label route is counted only where a reader is composed, and the contract publishes
 * that form (429 included). For the contract suite; a server built from it needs a rate limiter.
 */
export const STUB_LABEL_READING: LabelReadingComposition = Object.freeze({
  reader: createScriptedLabelReader(() => {
    throw new Error('the route-table stub reads no label');
  }),
  maxPhotoBytes: 1024,
  maxPhotoPixels: 1024,
  maxPhotoSidePixels: 1024,
  timeoutMs: 1000,
  maxReadsAtOnce: 1,
  callCostCeilingMicroUsd: 1,
  monthlySpendLimitMicroUsd: 1,
  dailySpendLimitMicroUsd: 1,
  dailyReadLimit: 1,
  dayAllowance: { take: () => Promise.reject(new Error('the route-table stub reads no label')) },
  runsAs: { providerKey: 'stub', modelKey: 'stub', promptChecksum: 'a'.repeat(64) },
});

/**
 * The stub domains of a process that has its stream settings (FIX-OPSW-014 D-2): the route table
 * then holds the Operations queue and case streams. For the suites that hold the whole route table
 * to the contract; a server built from it needs `settings.stream`.
 */
export function stubApiDomainsWithStreams(labelReading?: LabelReadingComposition): ApiDomains {
  const domains = stubApiDomains(labelReading);
  return Object.freeze({
    ...domains,
    operations: Object.freeze({
      ...domains.operations,
      stream: { notifier: createLocalStatusNotifier() },
    }),
  });
}

/** No label reader by default, as every deployable (FIX-DIAG-013 O-2). */
export function stubApiDomains(labelReading?: LabelReadingComposition): ApiDomains {
  const logger = createLogger({
    identity: {
      service_name: 'fixora-api',
      service_version: 'test',
      environment: 'development',
    },
    sink: createMemorySink(),
  });
  const customerIdentity = createCustomerIdentityApplication({
    database: NO_DATABASE,
    outbox: NO_OUTBOX,
    logger,
    telemetry: NOOP_TELEMETRY,
  });
  return Object.freeze({
    supply: stubSupplyRoutes(),
    fulfillment: stubFulfillmentRoutes(),
    serviceExecution: stubServiceExecutionRoutes(),
    engagement: stubEngagementRoutes(),
    ecosystem: stubEcosystemRoutes(),
    // FIX-CON-009: the route-table stub reads no report
    contractorJobReport: Object.freeze({
      contractorExists: () => Promise.reject(new Error('the route-table stub reads no contractor')),
      readJobReport: () => Promise.reject(new Error('the route-table stub reads no report')),
    }),
    commerce: stubCommerceRoutes(),
    operations: stubOperationsRoutes(),
    intelligence: stubIntelligenceRoutes(),
    growth: stubGrowthRoutes(),
    // FIX-PLAT-010: the route-table stub reads and writes no flag
    featureFlags: Object.freeze({
      listFeatureFlags: () => Promise.reject(new Error('the route-table stub reads no flag')),
      commands: Object.freeze({
        proposeFlagRollout: () => Promise.reject(new Error('the route-table stub writes no flag')),
        approveFlagRollout: () => Promise.reject(new Error('the route-table stub writes no flag')),
        declineFlagRollout: () => Promise.reject(new Error('the route-table stub writes no flag')),
      }),
    }),
    browserSignIn: { take: () => undefined },
    // FIX-MGMT-008 Part 2: the route-table stub reads and writes no setting
    businessSettings: stubBusinessSettings(),
    // G-PLAT-EVT-REDELIVER-1: the route-table stub records and reads no redelivery
    eventRedeliveries: Object.freeze({
      redeliveries: Object.freeze({
        request: () => Promise.reject(new Error('the route-table stub records no redelivery')),
        read: () => Promise.reject(new Error('the route-table stub reads no redelivery')),
        restartParked: () => Promise.reject(new Error('the route-table stub restarts no event')),
      }),
    }),
    // FIX-PLAT-009: the route-table stub reads no platform record
    platformRecords: Object.freeze({
      reads: Object.freeze({
        listAuditEvents: () =>
          Promise.reject(new Error('the route-table stub reads no audit event')),
        listJobFailures: () =>
          Promise.reject(new Error('the route-table stub reads no job failure')),
        revealAuditEvent: () =>
          Promise.reject(new Error('the route-table stub reveals no audit event')),
      }),
    }),
    customerIdentity,
    // FIX-ID-007: the organization routes over the same refusing application and a refusing Supply stub
    organization: Object.freeze({
      application: customerIdentity,
      organizations: Object.freeze({
        confirm: () => Promise.reject(new Error('the route-table stub reads no organization')),
      }),
    }),
    homeIntelligence: Object.freeze({
      application: createHomeIntelligenceApplication({
        database: NO_DATABASE,
        outbox: NO_OUTBOX,
        logger,
        telemetry: NOOP_TELEMETRY,
      }),
      propertyAccess: () =>
        Promise.reject(new Error('the route-table stub reads no property access')),
      // FIX-HO-015: the production composition over refusing reads (its declared errors are real)
      serviceHistoryText: composeServiceHistoryText({
        requests: {
          getServiceRequest: () =>
            Promise.reject(new Error('the route-table stub reads no request')),
        },
        workOrders: {
          getTechnicianFindings: () =>
            Promise.reject(new Error('the route-table stub reads no work order')),
          getInstalledParts: () =>
            Promise.reject(new Error('the route-table stub reads no work order')),
          getServiceOutcome: () =>
            Promise.reject(new Error('the route-table stub reads no work order')),
        },
      }),
    }),
    // FIX-RISK-005 D1: the Trust & Risk entry over the same refusing database and outbox
    trustRisk: Object.freeze({
      application: createTrustRiskApplication({
        database: NO_DATABASE,
        declared: createDeclaredPolicies([]),
        outbox: NO_OUTBOX,
        logger,
        telemetry: NOOP_TELEMETRY,
      }),
      geography: () => Promise.reject(new Error('the route-table stub reads no geography')),
      activeTrade: () => Promise.reject(new Error('the route-table stub reads no trade')),
      isSoleActivePlatformHolder: REFUSING_SOLE_HOLDER_QUERY,
      overrideScope: REFUSING_OVERRIDE_SCOPE,
      incidentWorkOrder: () =>
        Promise.reject(new Error('the route-table stub reads no work order')),
      blockSubject: REFUSING_BLOCK_SUBJECT,
      holdSubject: REFUSING_HOLD_SUBJECT,
      environment: 'development' as const,
    }),
    diagnosis: Object.freeze({
      application: createDiagnosisApplication({
        database: NO_DATABASE,
        outbox: NO_OUTBOX,
        logger,
        telemetry: NOOP_TELEMETRY,
        ...(labelReading === undefined
          ? {}
          : { labelReading, environment: 'development' as const }),
      }),
      propertyContext: () =>
        Promise.reject(new Error('the route-table stub reads no property context')),
      workOrderLabels: {
        permission: TECHNICIAN_WORK_ORDER_RECORD.permission,
        organizationOf: () => Promise.reject(new Error('the route-table stub reads no work order')),
        isAssignedTechnician: () =>
          Promise.reject(new Error('the route-table stub reads no work order')),
        homeownerOf: () => Promise.reject(new Error('the route-table stub reads no work order')),
        propertyOf: () => Promise.reject(new Error('the route-table stub reads no work order')),
      },
    }),
  });
}
