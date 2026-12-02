import { randomUUID } from 'node:crypto';

import { type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type { MetricDefinition } from '../../domain/aggregates/model.js';
import type { MetricDefinitionView } from '../../domain/aggregates/dto.js';
import {
  INTELLIGENCE_METRIC_NOT_IN_CATALOG,
  INTELLIGENCE_METRIC_UP_TO_DATE,
} from '../../domain/errors/intelligence-application-errors.js';
import { INTELLIGENCE_WRITE_CONFLICT } from '../../domain/errors/intelligence-errors.js';
import { isCode, isVersionNumber } from '../../domain/value-objects/checks.js';
import {
  type MetricCatalogEntry,
  catalogEntry,
  isCatalogMetric,
} from '../../domain/value-objects/metric-catalog.js';
import {
  type IntelligenceRuntime,
  iso,
  observed,
  readBody,
  readReason,
  requestInvalid,
  requireExpectedVersion,
  userActor,
} from './runtime.js';

/**
 * `DefineMetric` (FIX-INT-002 plan D-3, D-4; specification section 7; invariant 3; OD-W9-13 A).
 * Records the next definition version of a metric key, and only one the reviewed metric list holds
 * (`METRIC_CATALOG`), so every stored version names a reviewed meaning and nothing else can be
 * defined: no free metric, no target, band or threshold. `expected_version` is the newest version
 * the caller read, absent only while the key has none (the FIX-ENG-002 and FIX-PLAT-010 rule for a
 * first version); a stale one is `VERSION_CONFLICT` with the current version. A concurrent
 * definition of the same version loses on the unique key (`INTELLIGENCE_WRITE_CONFLICT`). One audit
 * row in the same transaction: the actor, the reason and the version (the requirement's audit rule).
 */
export interface DefineMetricInput {
  readonly actor: unknown;
  readonly metricKey: unknown;
  /** `{ expected_version?, reason }`. */
  readonly body: unknown;
  /** The new definition's id, minted once per handler run; a fresh uuid otherwise. */
  readonly definitionId?: string;
}

export interface MetricCommandResult {
  readonly outcome: 'created';
  readonly aggregateId: string;
  readonly data: { readonly metric_definition: MetricDefinitionView };
}

export function metricDefinitionView(
  definition: MetricDefinition,
  entry: MetricCatalogEntry | undefined,
): MetricDefinitionView {
  return Object.freeze({
    id: definition.id,
    metric_key: definition.metricKey,
    definition_version: definition.definitionVersion,
    value_kind: definition.valueKind,
    defined_at: iso(definition.createdAt),
    numerator_events: [...(entry?.numeratorEvents ?? [])],
    denominator_events: entry?.denominatorEvents ? [...entry.denominatorEvents] : null,
  });
}

export async function defineMetricCommand(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  input: DefineMetricInput,
): Promise<MetricCommandResult> {
  let definitionId: string | undefined;
  return observed(
    runtime,
    'DefineMetric',
    { type: 'MetricDefinition', id: () => definitionId },
    async () => {
      const actor = userActor(input.actor, 'DefineMetric');
      if (!isCode(input.metricKey)) throw requestInvalid(['metric_key']);
      const metricKey = input.metricKey;
      if (!isCatalogMetric(metricKey)) throw new AppError(INTELLIGENCE_METRIC_NOT_IN_CATALOG);
      const body = readBody(input.body, ['expected_version', 'reason']);
      const expected = body.expected_version;
      if (expected !== undefined && !isVersionNumber(expected)) {
        throw requestInvalid(['expected_version']);
      }
      const reason = readReason(body);

      const versions = await runtime.metrics.listMetricVersions(tx, metricKey);
      const current = versions.at(-1)?.definitionVersion ?? 0;
      if (expected === undefined) {
        if (current !== 0) {
          throw new AppError(VERSION_CONFLICT, { details: { current_version: current } });
        }
      } else {
        requireExpectedVersion(current, expected);
      }
      const next = current + 1;
      const entry = catalogEntry(metricKey, next);
      if (entry === undefined) throw new AppError(INTELLIGENCE_METRIC_UP_TO_DATE);

      const defined = await runtime.metrics.defineMetricVersion(tx, {
        id: input.definitionId ?? randomUUID(),
        metricKey,
        valueKind: entry.valueKind,
      });
      // the repository numbers the version itself (max + 1): a version defined under us between
      // the read and the insert would be another number, and is never answered as this one
      if (defined.definitionVersion !== next) throw new AppError(INTELLIGENCE_WRITE_CONFLICT);
      definitionId = defined.id;
      await runtime.audit(tx, {
        actor: { type: 'user', id: actor.userId },
        action: 'intelligence.metric.defined',
        resource: { type: 'metric_definition', id: defined.id },
        reason,
        before: { metric_key: metricKey, definition_version: current },
        after: {
          metric_key: metricKey,
          definition_version: defined.definitionVersion,
          value_kind: defined.valueKind,
        },
      });
      return Object.freeze({
        outcome: 'created' as const,
        aggregateId: defined.id,
        data: Object.freeze({ metric_definition: metricDefinitionView(defined, entry) }),
      });
    },
  );
}
