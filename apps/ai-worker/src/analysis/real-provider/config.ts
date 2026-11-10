import {
  ConfigError,
  type ConfigFinding,
  type SecretValue,
  type SectionValues,
  defineSection,
  field,
} from '@fixora/platform-config';

const OWNER = 'FIX-DIAG-007';
const SECTION = 'diagnosisAi';

/** The AI providers the worker may compose (FIX-DIAG-007 Part 2 plan P2-1): a closed set. */
export const AI_PROVIDERS = Object.freeze(['none', 'anthropic'] as const);
export type AiProviderKey = (typeof AI_PROVIDERS)[number];

/**
 * The `diagnosisAi` configuration category (FIX-DIAG-007 Part 2, ADR-0016). `DIAGNOSIS_AI_PROVIDER`
 * selects the provider and **defaults to `none`**, so a process without it composes no provider and
 * no analysis runs. The key and the three version ids are optional here and required together when
 * the provider is `anthropic` (`aiProviderSelectionFrom` refuses the start otherwise). On a hosted
 * environment the key is a sealed variable the owner creates, never a manifest value; the version
 * ids are the registered `ModelVersion`, `PromptVersion` and `RuleVersion` records (A-2) and are set
 * at activation. None is a founder, legal or commercial threshold.
 */
export const diagnosisAiSection = defineSection('diagnosisAi', {
  DIAGNOSIS_AI_PROVIDER: field
    .enum(AI_PROVIDERS, {
      description:
        'The AI provider the worker composes for diagnosis analysis: none (no analysis) or anthropic',
      owner: OWNER,
    })
    .withDefault('none'),
  DIAGNOSIS_ANTHROPIC_API_KEY: field
    .string({
      description: 'The API key of the AI provider account of this environment',
      owner: OWNER,
    })
    .secret()
    .optional(),
  DIAGNOSIS_AI_MODEL_VERSION_ID: field
    .string({
      description: 'The id of the registered ModelVersion the provider runs as (A-2)',
      owner: OWNER,
    })
    .optional(),
  DIAGNOSIS_AI_PROMPT_VERSION_ID: field
    .string({
      description: 'The id of the registered PromptVersion the analysis prompt is (A-2)',
      owner: OWNER,
    })
    .optional(),
  DIAGNOSIS_AI_RULE_VERSION_ID: field
    .string({
      description: 'The id of the registered RuleVersion the analysis follows (A-2)',
      owner: OWNER,
    })
    .optional(),
});

export type DiagnosisAiConfig = SectionValues<typeof diagnosisAiSection.fields>;

/** What a loaded `diagnosisAi` section selects. */
export type AiProviderSelection =
  | { readonly provider: 'none' }
  | {
      readonly provider: 'anthropic';
      readonly apiKey: SecretValue;
      readonly versions: {
        readonly modelVersionId: string;
        readonly promptVersionId: string;
        readonly ruleVersionId: string;
      };
    };

/** The keys that must be present together when the provider is `anthropic`. */
const REQUIRED_WITH_PROVIDER = Object.freeze([
  'DIAGNOSIS_ANTHROPIC_API_KEY',
  'DIAGNOSIS_AI_MODEL_VERSION_ID',
  'DIAGNOSIS_AI_PROMPT_VERSION_ID',
  'DIAGNOSIS_AI_RULE_VERSION_ID',
] as const);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * OD-W2-09 (ADR-0016): signed vendor terms meeting FD-14 statement 7 are the beta entry gate, and
 * until they are signed only non-customer test media may reach the provider. A production process
 * serves invited, real customers, so the real provider is **refused in production** until a reviewed
 * change flips this constant with the evidence of the signed terms. Development and Staging carry
 * test media only (G-1 of the Part 1 record: invited users are only ever on production).
 */
export const PRODUCTION_PROVIDER_TERMS_SIGNED = false;

/**
 * The provider a loaded section selects. `none` composes nothing. With `anthropic`, every missing
 * key is one `CONFIG_MISSING` finding of a thrown `ConfigError`, named by key and never by value,
 * so the process refuses to start instead of failing on the first case; a version id that is not a
 * uuid, and the provider in production while the terms are unsigned, are `CONFIG_INVALID`.
 */
export function aiProviderSelectionFrom(
  config: DiagnosisAiConfig,
  appEnv: string,
  termsSigned: boolean = PRODUCTION_PROVIDER_TERMS_SIGNED,
): AiProviderSelection {
  if (config.DIAGNOSIS_AI_PROVIDER !== 'anthropic') return Object.freeze({ provider: 'none' });
  const values: Readonly<Record<(typeof REQUIRED_WITH_PROVIDER)[number], unknown>> = config;
  const findings: ConfigFinding[] = REQUIRED_WITH_PROVIDER.filter(
    (key) => values[key] === undefined,
  ).map((key) => ({
    code: 'CONFIG_MISSING',
    section: SECTION,
    key,
    message: 'is required when DIAGNOSIS_AI_PROVIDER is anthropic',
    owner: OWNER,
  }));
  for (const key of [
    'DIAGNOSIS_AI_MODEL_VERSION_ID',
    'DIAGNOSIS_AI_PROMPT_VERSION_ID',
    'DIAGNOSIS_AI_RULE_VERSION_ID',
  ] as const) {
    const value = config[key];
    if (value !== undefined && !UUID.test(value)) {
      findings.push({
        code: 'CONFIG_INVALID',
        section: SECTION,
        key,
        message: 'must be a lower-case uuid',
        owner: OWNER,
      });
    }
  }
  if (appEnv === 'production' && !termsSigned) {
    findings.push({
      code: 'CONFIG_INVALID',
      section: SECTION,
      key: 'DIAGNOSIS_AI_PROVIDER',
      message:
        'is refused in production until the signed vendor terms are recorded (OD-W2-09, ADR-0016)',
      owner: OWNER,
    });
  }
  const apiKey = config.DIAGNOSIS_ANTHROPIC_API_KEY;
  const modelVersionId = config.DIAGNOSIS_AI_MODEL_VERSION_ID;
  const promptVersionId = config.DIAGNOSIS_AI_PROMPT_VERSION_ID;
  const ruleVersionId = config.DIAGNOSIS_AI_RULE_VERSION_ID;
  if (
    findings.length > 0 ||
    apiKey === undefined ||
    modelVersionId === undefined ||
    promptVersionId === undefined ||
    ruleVersionId === undefined
  ) {
    throw new ConfigError(findings);
  }
  return Object.freeze({
    provider: 'anthropic',
    apiKey,
    versions: Object.freeze({ modelVersionId, promptVersionId, ruleVersionId }),
  });
}
