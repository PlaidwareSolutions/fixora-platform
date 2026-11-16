import { randomUUID } from 'node:crypto';

import {
  governanceWithEvidenceReturns,
  isApprovedRecommendationCode,
} from '@fixora/domain-diagnosis-ai/application';
import { ConfigError, SecretValue, loadServerConfig } from '@fixora/platform-config';
import { isRecord } from '@fixora/shared-types';

import type { AnalysisEvidence, AnalysisRequest } from '../ports.js';
import { REAL_PROVIDER_KEY } from './anthropic.js';
import { aiProviderSelectionFrom, diagnosisAiSection } from './config.js';
import { REAL_PROVIDER_MODEL, createRealProvider } from './index.js';
import { SYNTHETIC_CASE } from './synthetic-case.js';

/**
 * The controlled real-provider run (FIX-VS-002 Part 2, Primary Flow step 5; OD-W2-01, OD-W2-09,
 * founder round 16): ONE analysis of the committed synthetic case through the REAL adapter, run by
 * hand by the person who holds the key, never by CI and never by the deployed worker.
 *
 * What it refuses, in order, with a stable code and before any network use:
 * - `REAL_RUN_NOT_OPTED_IN`: `FIXORA_REAL_PROVIDER_RUN` is not exactly `REAL_RUN_OPT_IN_VALUE`;
 * - `REAL_RUN_PRODUCTION_REFUSED`: `APP_ENV` is `production` or unset (only a named test
 *   environment may spend);
 * - a `ConfigError` (named keys, never values): the provider is not `anthropic`, or the key or one
 *   of the three version ids is missing or malformed;
 * - `REAL_RUN_SECOND_CALL`: more than one request would be sent (the wrapper allows exactly one;
 *   the adapter's own retries do not exist, the orchestrator owns them and is not used here);
 * - `REAL_RUN_GEO_NOT_US`: the request does not carry `inference_geo: us` or names another model.
 *
 * What it records (and prints, never the key, a link or the case text): the model the vendor says
 * it served, the model the repository registered, the three version ids, token counts, the cost in
 * micro-US-dollars from the committed price list, the outcome and the codes the model produced.
 *
 * What it proves about publication: no recommendation code is derived from the answer (H-Result,
 * open: there is no mapping), and every candidate - each code the model produced and each interim
 * code of founder round 16 - is checked against the governed list the deployed composition builds
 * (`governanceWithEvidenceReturns`, no list): none is approved, so `PublishPreliminaryResult`
 * refuses (`DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED`, A-51, proved by the Diagnosis suite) and
 * the answer cannot reach a household. This is a composition-level check, not a database run.
 */

export const REAL_RUN_OPT_IN_VARIABLE = 'FIXORA_REAL_PROVIDER_RUN';
export const REAL_RUN_OPT_IN_VALUE = 'ONE_CALL_SYNTHETIC_MEDIA_ONLY_SPEND_ACCEPTED';
/** Optional: a short-lived signed read link to a SYNTHETIC picture the runner made and owns. */
export const REAL_RUN_IMAGE_URL_VARIABLE = 'FIXORA_REAL_RUN_SYNTHETIC_IMAGE_URL';

/**
 * The interim codes of founder round 16 (`safety-wording-interim-2026-11.md` part b), INTERIM -
 * pending counsel review. They are used here only as candidates the guard must refuse; none is
 * approved in any composition and none is mapped to any answer.
 */
export const INTERIM_CANDIDATE_CODES = Object.freeze([
  'NO_ACTION_NEEDED',
  'MONITOR_AND_REINSPECT',
  'PROFESSIONAL_REPAIR_RECOMMENDED',
  'REPLACEMENT_RECOMMENDED',
  'ONSITE_INSPECTION_REQUIRED',
  'SAFETY_REMEDIATION_REQUIRED',
]);

export class RealRunRefusal extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = 'RealRunRefusal';
    this.code = code;
  }
}

export interface ControlledRunRecord {
  readonly provider: string;
  readonly registeredModel: string;
  readonly servedModel: string | null;
  readonly versions: {
    readonly modelVersionId: string;
    readonly promptVersionId: string;
    readonly ruleVersionId: string;
  };
  readonly inferenceGeo: 'us';
  readonly calls: 1;
  readonly withImage: boolean;
  readonly usage: { readonly inputUnits: number; readonly outputUnits: number } | null;
  readonly costMicroUsd: number | null;
  readonly outcome: string | null;
  readonly hypothesisCodes: readonly string[];
  readonly findingCodes: readonly string[];
  readonly publication: {
    readonly candidates: readonly string[];
    readonly approved: readonly string[];
    readonly reachesAHousehold: false;
  };
}

type Env = Readonly<Record<string, string | undefined>>;

const strings = (value: unknown, key: string): string[] =>
  Array.isArray(value)
    ? (value as unknown[]).flatMap((item) =>
        isRecord(item) && typeof item[key] === 'string' ? [item[key]] : [],
      )
    : [];

/** One controlled call. `fetchImpl` is the test seam; the entry point never passes one. */
export async function runControlledAnalysis(
  env: Env,
  fetchImpl: typeof fetch = fetch,
): Promise<ControlledRunRecord> {
  if (env[REAL_RUN_OPT_IN_VARIABLE] !== REAL_RUN_OPT_IN_VALUE) {
    throw new RealRunRefusal('REAL_RUN_NOT_OPTED_IN');
  }
  const appEnv = env.APP_ENV;
  if (appEnv === undefined || appEnv === '' || appEnv === 'production') {
    throw new RealRunRefusal('REAL_RUN_PRODUCTION_REFUSED');
  }
  const source: Record<string, string> = {
    SERVICE_NAME: 'fixora-ai-worker',
    SERVICE_VERSION: 'controlled-run',
    NODE_ENV: 'production',
  };
  for (const [key, value] of Object.entries(env)) if (value !== undefined) source[key] = value;
  const { config } = loadServerConfig({ source, sections: [diagnosisAiSection] });
  const selection = aiProviderSelectionFrom(config.diagnosisAi, appEnv);
  if (selection.provider !== 'anthropic') throw new ConfigError([]);

  // exactly one request, to the sourced model, with US-only inference; read what the vendor served
  let calls = 0;
  let servedModel: string | null = null;
  const guarded: typeof fetch = async (input, init) => {
    calls += 1;
    if (calls > 1) throw new RealRunRefusal('REAL_RUN_SECOND_CALL');
    const sent: unknown = JSON.parse(typeof init?.body === 'string' ? init.body : 'null');
    if (!isRecord(sent) || sent.inference_geo !== 'us' || sent.model !== REAL_PROVIDER_MODEL) {
      throw new RealRunRefusal('REAL_RUN_GEO_NOT_US');
    }
    const response = await fetchImpl(input, init);
    try {
      const body: unknown = JSON.parse(await response.clone().text());
      if (isRecord(body) && typeof body.model === 'string') servedModel = body.model;
    } catch {
      // an unreadable body is reported by the adapter as a failed call; the model stays unknown
    }
    return response;
  };

  const imageUrl = env[REAL_RUN_IMAGE_URL_VARIABLE];
  const evidence: AnalysisEvidence[] =
    imageUrl === undefined || imageUrl === ''
      ? []
      : [
          {
            assetId: randomUUID(),
            contentType: 'image/jpeg',
            readUrl: new SecretValue(imageUrl),
            derived: true,
          },
        ];
  const request: AnalysisRequest = {
    caseId: randomUUID(),
    propertyContextVersion: 1,
    evidence,
    transcripts: [{ assetId: SYNTHETIC_CASE.assetId, text: SYNTHETIC_CASE.transcript }],
    intakeAnswers: SYNTHETIC_CASE.intakeAnswers,
  };
  const provider = createRealProvider(selection, { fetch: guarded });
  const answer = await provider.analyze(request, { signal: AbortSignal.timeout(120_000) });

  const output = isRecord(answer.output) ? answer.output : {};
  const hypothesisCodes = strings(output.hypotheses, 'hypothesisCode');
  const findingCodes = strings(output.safetyFindings, 'findingCode');
  const settings = governanceWithEvidenceReturns(2).settings;
  const candidates = [
    ...new Set([...hypothesisCodes, ...findingCodes, ...INTERIM_CANDIDATE_CODES]),
  ];
  const approved = candidates.filter((code) => isApprovedRecommendationCode(settings, code));
  if (approved.length > 0) {
    // a deployed composition lists no code: if one is approved the premise of this run is broken
    throw new RealRunRefusal('REAL_RUN_GUARD_PREMISE_BROKEN');
  }
  return Object.freeze({
    provider: REAL_PROVIDER_KEY,
    registeredModel: REAL_PROVIDER_MODEL,
    servedModel,
    versions: selection.versions,
    inferenceGeo: 'us',
    calls: 1,
    withImage: evidence.length > 0,
    usage: answer.usage ?? null,
    costMicroUsd: answer.costMicroUsd ?? null,
    outcome: typeof output.outcome === 'string' ? output.outcome : null,
    hypothesisCodes,
    findingCodes,
    publication: Object.freeze({ candidates, approved, reachesAHousehold: false }),
  });
}
