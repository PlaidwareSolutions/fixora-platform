import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { type Document, parseDocument } from 'yaml';

import {
  type BaselineOutcome,
  DEFAULT_BASELINE_REF,
  compareContracts,
  readBaseline,
} from './baseline.js';
import {
  CLIENT_GENERATED_DIRECTORY,
  CLIENT_GENERATED_FILES,
  ClientGenerationError,
  type ClientGeneratedFile,
  generatedClientArtefacts,
} from './client.js';
import { ApiContractError, type ContractFinding } from './errors.js';
import { GENERATED_FILES, type GeneratedFile, generatedArtefacts } from './generate.js';
import { type OperationSummary, analyseComponentResponses, analyseDocument } from './rules.js';

/** Where the contract and its generated artefacts live, relative to the repository root. */
export const CONTRACT_PATH = 'contracts/api/openapi.yaml';
export const GENERATED_DIRECTORY = 'contracts/generated/api';

export interface LoadOptions {
  /** The repository root (the directory holding `pnpm-workspace.yaml`). */
  readonly repositoryRoot: string;
  /**
   * The git reference the last accepted contract is read from (`origin/main` by default), or
   * `false` to skip the breaking-change comparison, which only the generator and tests do.
   */
  readonly baseline?: string | false;
}

export interface ApiContract {
  /** The parsed document, frozen. */
  readonly document: unknown;
  readonly info: { readonly title: string; readonly version: string };
  readonly operations: readonly OperationSummary[];
  /** Whether the document was compared with the last accepted contract. */
  readonly baseline: 'compared' | 'absent' | 'skipped';
}

function freeze(value: unknown, seen = new Set<object>()): unknown {
  if (typeof value !== 'object' || value === null || seen.has(value)) return value;
  seen.add(value);
  for (const entry of Object.values(value as Record<string, unknown>)) freeze(entry, seen);
  return Object.freeze(value);
}

/**
 * Parses the YAML source strictly: YAML 1.2 only, no duplicate keys, no anchors or aliases (a
 * document is a tree, so nothing downstream can loop), and every parser warning (an unresolved tag,
 * for example) is a failure rather than a value silently kept or dropped. Each problem is one
 * `OAS_SYNTAX` finding naming its line and the parser's code, never the text.
 */
export function parseContract(text: string): {
  readonly document: unknown;
  readonly findings: readonly ContractFinding[];
} {
  const findings: ContractFinding[] = [];
  const report = (
    problem: { readonly code?: unknown; readonly linePos?: readonly { line?: number }[] },
    what: string,
  ): void => {
    const line = problem.linePos?.[0]?.line;
    const code = typeof problem.code === 'string' ? ` (${problem.code})` : '';
    findings.push({
      code: 'OAS_SYNTAX',
      pointer: '/',
      message: `${what}${line === undefined ? '' : ` at line ${String(line)}`}${code}`,
    });
  };
  let parsed: Document.Parsed;
  try {
    parsed = parseDocument(text, { prettyErrors: true, uniqueKeys: true, logLevel: 'silent' });
  } catch (error) {
    report(error as { code?: unknown }, 'the YAML does not parse');
    return { document: undefined, findings };
  }
  for (const problem of parsed.errors) report(problem, 'the YAML does not parse');
  for (const problem of parsed.warnings)
    report(problem, 'the YAML carries a construct the contract does not allow');
  if (parsed.directives.yaml.explicit === true && parsed.directives.yaml.version !== '1.2') {
    report({}, 'only YAML 1.2 is accepted');
  }
  if (findings.length > 0) return { document: undefined, findings };
  try {
    const document: unknown = parsed.toJS({ maxAliasCount: 0 });
    return { document, findings };
  } catch {
    report({}, 'YAML anchors and aliases are not allowed; share a definition with $ref');
    return { document: undefined, findings };
  }
}

/** The generated artefacts as they are in the working tree; `undefined` for a missing one. */
export function readGenerated(
  repositoryRoot: string,
): ReadonlyMap<GeneratedFile, string | undefined> {
  const directory = resolve(repositoryRoot, GENERATED_DIRECTORY);
  return new Map(
    GENERATED_FILES.map((file) => {
      const path = join(directory, file);
      return [file, existsSync(path) ? readFileSync(path, 'utf8') : undefined] as const;
    }),
  );
}

/**
 * Whether the repository carries the client package (`packages/api-client/package.json`): the
 * client files are generated and checked only there, so a fixture repository without that package
 * is checked for the contract artefacts alone.
 */
export function hasClientPackage(repositoryRoot: string): boolean {
  return existsSync(
    resolve(repositoryRoot, CLIENT_GENERATED_DIRECTORY, '..', '..', 'package.json'),
  );
}

/** The generated client files of `@fixora/api-client` as they are in the working tree (FIX-HO-001 D1). */
export function readGeneratedClient(
  repositoryRoot: string,
): ReadonlyMap<ClientGeneratedFile, string | undefined> {
  const directory = resolve(repositoryRoot, CLIENT_GENERATED_DIRECTORY);
  return new Map(
    CLIENT_GENERATED_FILES.map((file) => {
      const path = join(directory, file);
      return [file, existsSync(path) ? readFileSync(path, 'utf8') : undefined] as const;
    }),
  );
}

/** The client files for an analysed document, or the finding that stops their generation. */
function clientArtefacts(
  document: unknown,
  operations: readonly OperationSummary[],
): {
  readonly files?: ReadonlyMap<ClientGeneratedFile, string>;
  readonly finding?: ContractFinding;
} {
  try {
    return { files: generatedClientArtefacts(document, operations) };
  } catch (error) {
    if (!(error instanceof ClientGenerationError)) throw error;
    return { finding: { code: 'OAS_SHAPE', pointer: error.pointer, message: error.message } };
  }
}

export interface AnalysisInput {
  readonly text: string;
  /** The generated client files present in the working tree; omit to skip their staleness check. */
  readonly generatedClient?: ReadonlyMap<ClientGeneratedFile, string | undefined>;
  /** The generated artefacts present in the working tree; omit to skip the staleness check. */
  readonly generated?: ReadonlyMap<GeneratedFile, string | undefined>;
  /**
   * The last accepted contract, read only when the document is otherwise valid (so an invalid
   * document never runs git); omit to skip the breaking-change comparison.
   */
  readonly baseline?: () => BaselineOutcome;
}

export interface Analysis {
  readonly document: unknown;
  readonly operations: readonly OperationSummary[];
  readonly findings: readonly ContractFinding[];
  readonly baseline: ApiContract['baseline'];
}

/**
 * The whole pipeline over in-memory inputs: parse, the document rules, the staleness of the
 * generated artefacts, the comparison with the last accepted contract. Every finding is collected;
 * nothing throws. The loader and the tests share it.
 */
export function analyseContract(input: AnalysisInput): Analysis {
  const parsed = parseContract(input.text);
  if (parsed.findings.length > 0) {
    return { document: undefined, operations: [], findings: parsed.findings, baseline: 'skipped' };
  }
  const analysis = analyseDocument(parsed.document);
  const findings: ContractFinding[] = [
    ...analysis.findings,
    ...analyseComponentResponses(parsed.document),
  ];
  if (input.generated !== undefined) {
    const expected = generatedArtefacts(parsed.document, analysis.operations);
    for (const [file, content] of expected) {
      const actual = input.generated.get(file);
      if (actual === undefined) {
        findings.push({
          code: 'OAS_GENERATED_STALE',
          pointer: `${GENERATED_DIRECTORY}/${file}`,
          message: 'missing; run pnpm contracts:generate',
        });
      } else if (actual !== content) {
        findings.push({
          code: 'OAS_GENERATED_STALE',
          pointer: `${GENERATED_DIRECTORY}/${file}`,
          message:
            "differs from the generator's output for the current document; run pnpm contracts:generate",
        });
      }
    }
  }
  if (input.generatedClient !== undefined && findings.length === 0) {
    const client = clientArtefacts(parsed.document, analysis.operations);
    if (client.finding !== undefined) findings.push(client.finding);
    for (const [file, content] of client.files ?? []) {
      const actual = input.generatedClient.get(file);
      if (actual !== content) {
        findings.push({
          code: 'OAS_GENERATED_STALE',
          pointer: `${CLIENT_GENERATED_DIRECTORY}/${file}`,
          message:
            actual === undefined
              ? 'missing; run pnpm contracts:generate'
              : "differs from the generator's output for the current document; run pnpm contracts:generate",
        });
      }
    }
  }
  let baseline: ApiContract['baseline'] = 'skipped';
  if (input.baseline !== undefined && findings.length === 0) {
    const outcome = input.baseline();
    switch (outcome.kind) {
      case 'document':
        baseline = 'compared';
        findings.push(...compareContracts(outcome.document, parsed.document));
        break;
      case 'absent':
        baseline = 'absent';
        break;
      case 'unreadable':
        findings.push({
          code: 'OAS_BASELINE_UNREADABLE',
          pointer: '/',
          message: `the last accepted contract could not be read: ${outcome.reason}`,
        });
        break;
    }
  }
  return { document: parsed.document, operations: analysis.operations, findings, baseline };
}

function readContractText(repositoryRoot: string): {
  readonly text?: string;
  readonly finding?: ContractFinding;
} {
  try {
    return { text: readFileSync(resolve(repositoryRoot, CONTRACT_PATH), 'utf8') };
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    return {
      finding: {
        code: 'OAS_FILE_UNREADABLE',
        pointer: CONTRACT_PATH,
        message: `cannot be read${typeof code === 'string' ? ` (${code})` : ''}`,
      },
    };
  }
}

/**
 * Loads `contracts/api/openapi.yaml` from disk, checks the generated artefacts and, unless told not
 * to, compares the document with the last accepted contract. Throws `ApiContractError` with every
 * finding when the contract is not fully valid; a broken contract is never partly usable.
 */
export function loadApiContract(options: LoadOptions): ApiContract {
  const source = readContractText(options.repositoryRoot);
  if (source.text === undefined)
    throw new ApiContractError(source.finding === undefined ? [] : [source.finding]);
  const ref = options.baseline ?? DEFAULT_BASELINE_REF;
  const analysis = analyseContract({
    text: source.text,
    generated: readGenerated(options.repositoryRoot),
    ...(hasClientPackage(options.repositoryRoot)
      ? { generatedClient: readGeneratedClient(options.repositoryRoot) }
      : {}),
    ...(ref === false ? {} : { baseline: () => readBaseline(options.repositoryRoot, ref) }),
  });
  if (analysis.findings.length > 0) throw new ApiContractError(analysis.findings);
  const document = freeze(analysis.document) as { info: { title: string; version: string } };
  return Object.freeze({
    document,
    info: Object.freeze({ title: document.info.title, version: document.info.version }),
    operations: Object.freeze(analysis.operations),
    baseline: analysis.baseline,
  });
}

/**
 * Writes the generated artefacts for the document on disk, after the document rules pass (a broken
 * document generates nothing). Returns the files whose content changed. Throws `ApiContractError`
 * on findings.
 */
export function writeGeneratedArtefacts(repositoryRoot: string): readonly string[] {
  const source = readContractText(repositoryRoot);
  if (source.text === undefined)
    throw new ApiContractError(source.finding === undefined ? [] : [source.finding]);
  const analysis = analyseContract({ text: source.text });
  if (analysis.findings.length > 0) throw new ApiContractError(analysis.findings);
  const directory = resolve(repositoryRoot, GENERATED_DIRECTORY);
  mkdirSync(directory, { recursive: true });
  const current = readGenerated(repositoryRoot);
  const changed: string[] = [];
  for (const [file, content] of generatedArtefacts(analysis.document, analysis.operations)) {
    if (current.get(file) === content) continue;
    writeFileSync(join(directory, file), content);
    changed.push(file);
  }
  // FIX-HO-001 D1: the generated client of @fixora/api-client, from the same valid document
  if (!hasClientPackage(repositoryRoot)) return changed;
  const client = clientArtefacts(analysis.document, analysis.operations);
  if (client.finding !== undefined) throw new ApiContractError([client.finding]);
  const clientDirectory = resolve(repositoryRoot, CLIENT_GENERATED_DIRECTORY);
  mkdirSync(clientDirectory, { recursive: true });
  const currentClient = readGeneratedClient(repositoryRoot);
  for (const [file, content] of client.files ?? []) {
    if (currentClient.get(file) === content) continue;
    writeFileSync(join(clientDirectory, file), content);
    changed.push(`${CLIENT_GENERATED_DIRECTORY}/${file}`);
  }
  return changed;
}

/** The nearest ancestor of `start` that holds `pnpm-workspace.yaml`, or `undefined`. */
export function findRepositoryRoot(start: string): string | undefined {
  let current = resolve(start);
  for (;;) {
    if (existsSync(join(current, 'pnpm-workspace.yaml'))) return current;
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}
