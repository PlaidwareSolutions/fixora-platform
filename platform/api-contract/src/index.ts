/**
 * @fixora/platform-api-contract (FIX-API-002).
 *
 * The OpenAPI contract pipeline of the Fixora API: the loader of `contracts/api/openapi.yaml`, the
 * rules of the API & Contract Specification section 24 as coded findings, the deterministic
 * generator of the artefacts under `contracts/generated/api`, the breaking-change comparison with
 * the last accepted contract, and the `contracts:validate` and `contracts:generate` commands.
 * Server-only tooling; it serves no request and wires nothing. The fixture repository for tests
 * lives on the separate `@fixora/platform-api-contract/testing` entry.
 */
export {
  ApiContractError,
  CONTRACT_FINDING_CODES,
  formatContractFinding,
  pointer,
} from './errors.js';
export type { ContractFinding, ContractFindingCode } from './errors.js';
export {
  CONTRACT_GRAMMAR,
  ENVELOPE_SCHEMAS,
  ERROR_ENVELOPE_SCHEMA,
  ERROR_STATUSES,
  OPERATION_METHODS,
  PATH_PREFIXES,
  analyseComponentResponses,
  analyseDocument,
  parseRef,
} from './rules.js';
export type { DocumentAnalysis, OperationMethod, OperationSummary } from './rules.js';
export {
  GENERATED_FILES,
  GENERATED_NOTICE,
  generatedArtefacts,
  renderOpenApiJson,
  renderOperationsJson,
} from './generate.js';
export type { GeneratedFile, OperationsArtefact } from './generate.js';
export {
  CLIENT_GENERATED_DIRECTORY,
  CLIENT_GENERATED_FILES,
  CLIENT_GENERATED_NOTICE,
  ClientGenerationError,
  SCHEMA_KEYWORDS,
  generatedClientArtefacts,
  renderSchema,
} from './client.js';
export type { ClientGeneratedFile } from './client.js';
export { BASELINE_PATH, DEFAULT_BASELINE_REF, compareContracts, readBaseline } from './baseline.js';
export type { BaselineOutcome } from './baseline.js';
export {
  CONTRACT_PATH,
  GENERATED_DIRECTORY,
  analyseContract,
  findRepositoryRoot,
  loadApiContract,
  parseContract,
  readGenerated,
  hasClientPackage,
  readGeneratedClient,
  writeGeneratedArtefacts,
} from './load.js';
export type { Analysis, AnalysisInput, ApiContract, LoadOptions } from './load.js';
