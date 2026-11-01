import { execFileSync } from 'node:child_process';

import { isRecord } from '@fixora/shared-types';

import { type ContractFinding, pointer } from './errors.js';
import { OPERATION_METHODS, parseRef } from './rules.js';

/** Where the last accepted contract is read from: the generated JSON on the main branch. */
export const DEFAULT_BASELINE_REF = 'origin/main';
export const BASELINE_PATH = 'contracts/generated/api/openapi.json';

/**
 * A git reference the pipeline accepts: a branch, tag, remote branch or revision expression made of
 * letters, digits and the punctuation git uses, never starting with a dash, so a reference can never
 * be read as a git option.
 */
const GIT_REF = /^[A-Za-z0-9][A-Za-z0-9._/@{}^~-]{0,255}$/;

export type BaselineOutcome =
  | { readonly kind: 'document'; readonly document: unknown }
  | { readonly kind: 'absent'; readonly reason: string }
  | { readonly kind: 'unreadable'; readonly reason: string };

/** Runs one git command in the C locale; `undefined` when it exits non-zero. */
function git(repositoryRoot: string, args: readonly string[]): string | undefined {
  try {
    return execFileSync('git', [...args], {
      cwd: repositoryRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, LC_ALL: 'C', LANG: 'C', LANGUAGE: 'C' },
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return undefined;
  }
}

/**
 * Reads the last accepted contract through git. `absent` when the reference resolves to a commit
 * that has no such file yet (the pipeline's own introduction); `unreadable` when the reference does
 * not resolve, the directory is not a git repository, git is not available or the file is not JSON,
 * which the validation fails closed on rather than skipping the breaking-change check silently. The
 * decision never depends on git's message text, which is localised.
 */
export function readBaseline(
  repositoryRoot: string,
  ref: string = DEFAULT_BASELINE_REF,
): BaselineOutcome {
  if (!GIT_REF.test(ref)) {
    return { kind: 'unreadable', reason: 'the baseline reference is not a plain git reference' };
  }
  if (git(repositoryRoot, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]) === undefined) {
    return { kind: 'unreadable', reason: `${ref} does not resolve to a commit here` };
  }
  if (git(repositoryRoot, ['cat-file', '-e', `${ref}:${BASELINE_PATH}`]) === undefined) {
    return { kind: 'absent', reason: `${ref} has no ${BASELINE_PATH}` };
  }
  const text = git(repositoryRoot, ['show', `${ref}:${BASELINE_PATH}`]);
  if (text === undefined)
    return { kind: 'unreadable', reason: `${ref}:${BASELINE_PATH} cannot be read` };
  try {
    const document = JSON.parse(text) as unknown;
    if (!isRecord(document) || !isRecord(document.paths)) {
      return {
        kind: 'unreadable',
        reason: `${ref}:${BASELINE_PATH} is not an OpenAPI document with paths`,
      };
    }
    return { kind: 'document', document };
  } catch {
    return { kind: 'unreadable', reason: `${ref}:${BASELINE_PATH} is not valid JSON` };
  }
}

type Report = (at: string, message: string) => void;
type Direction = 'request' | 'response';

function componentSchemas(document: unknown): Record<string, unknown> {
  const components = isRecord(document) ? document.components : undefined;
  const schemas = isRecord(components) ? components.schemas : undefined;
  return isRecord(schemas) ? schemas : {};
}

/** Follows a local `$ref` to its schema within one document; a dangling reference is `undefined`. */
function resolve(document: unknown, schema: unknown, seen: Set<string>): unknown {
  if (!isRecord(schema) || typeof schema.$ref !== 'string') return schema;
  const parsed = parseRef(schema.$ref);
  if (parsed?.kind !== 'schemas' || seen.has(parsed.name)) return undefined;
  seen.add(parsed.name);
  return resolve(document, componentSchemas(document)[parsed.name], seen);
}

function typeOf(schema: unknown): string {
  if (!isRecord(schema)) return 'unknown';
  const type = schema.type;
  if (Array.isArray(type)) return (type as unknown[]).map(String).sort().join('|');
  return typeof type === 'string' ? type : 'unknown';
}

const stringSet = (value: unknown): Set<string> =>
  new Set(Array.isArray(value) ? (value as unknown[]).map((item) => JSON.stringify(item)) : []);

const COMPOSITIONS = ['allOf', 'oneOf', 'anyOf'] as const;
/** Validation keywords whose introduction or change can refuse a request a client already sends. */
const CONSTRAINTS = [
  'minLength',
  'maxLength',
  'pattern',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'minItems',
  'maxItems',
  'uniqueItems',
] as const;
/** The error envelope every error response shares, compared through its references (ErrorBody, ResponseMeta). */
const SHARED_RESPONSE_SCHEMAS = ['ErrorEnvelope'] as const;

interface Side {
  readonly document: unknown;
  readonly schema: unknown;
}

/**
 * Compares two schemas as a client would experience them. `request`: what the client sends, so a
 * removed property, a new requirement (a property made required, an enum or const introduced or
 * narrowed, additional properties forbidden), a changed type or format breaks it. `response`: what
 * the client reads, so a removed property, a property no longer guaranteed, a changed type or
 * format, a widened enum or a changed const breaks it. Compositions are compared member by member;
 * a changed number of members is breaking either way. Recurses through properties and items.
 */
function compareSchemas(
  base: Side,
  current: Side,
  at: string,
  direction: Direction,
  report: Report,
  depth = 0,
): void {
  if (depth > 32) return;
  const b = resolve(base.document, base.schema, new Set());
  const c = resolve(current.document, current.schema, new Set());
  if (b === undefined || c === undefined) return; // a dangling reference is OAS_REF's finding
  if (typeOf(b) !== typeOf(c)) {
    report(at, `type changed from ${typeOf(b)} to ${typeOf(c)}`);
    return;
  }
  if (!isRecord(b) || !isRecord(c)) return;
  if (b.format !== c.format) report(`${at}/format`, 'format changed');
  if (b.const !== undefined || c.const !== undefined) {
    if (JSON.stringify(b.const) !== JSON.stringify(c.const)) report(`${at}/const`, 'const changed');
  }
  const before = stringSet(b.enum);
  const after = stringSet(c.enum);
  if (direction === 'request') {
    if (!Array.isArray(b.enum) && Array.isArray(c.enum))
      report(`${at}/enum`, 'a value set was imposed on a field clients could send freely');
    for (const value of before)
      if (!after.has(value)) report(`${at}/enum`, 'a value a client may send was removed');
    if (b.additionalProperties !== false && c.additionalProperties === false) {
      report(
        `${at}/additionalProperties`,
        'additional properties clients could send are now refused',
      );
    }
    for (const keyword of CONSTRAINTS) {
      if (JSON.stringify(b[keyword]) !== JSON.stringify(c[keyword]) && c[keyword] !== undefined) {
        report(
          `${at}${pointer(keyword)}`,
          `${keyword} was introduced or changed on what clients send`,
        );
      }
    }
  } else {
    for (const value of after)
      if (!before.has(value)) report(`${at}/enum`, 'a value a client may not know was added');
  }
  const bProps = isRecord(b.properties) ? b.properties : {};
  const cProps = isRecord(c.properties) ? c.properties : {};
  const bRequired = new Set(Array.isArray(b.required) ? (b.required as unknown[]).map(String) : []);
  const cRequired = new Set(Array.isArray(c.required) ? (c.required as unknown[]).map(String) : []);
  for (const name of Object.keys(bProps)) {
    if (!(name in cProps)) {
      report(`${at}/properties${pointer(name)}`, 'property removed');
      continue;
    }
    compareSchemas(
      { document: base.document, schema: bProps[name] },
      { document: current.document, schema: cProps[name] },
      `${at}/properties${pointer(name)}`,
      direction,
      report,
      depth + 1,
    );
  }
  if (direction === 'request') {
    for (const name of cRequired)
      if (!bRequired.has(name)) report(`${at}/required`, `property "${name}" became required`);
  } else {
    for (const name of bRequired)
      if (!cRequired.has(name))
        report(`${at}/required`, `property "${name}" is no longer guaranteed`);
  }
  if (b.items !== undefined || c.items !== undefined) {
    if (b.items === undefined || c.items === undefined) report(`${at}/items`, 'items changed');
    else
      compareSchemas(
        { document: base.document, schema: b.items },
        { document: current.document, schema: c.items },
        `${at}/items`,
        direction,
        report,
        depth + 1,
      );
  }
  for (const keyword of COMPOSITIONS) {
    const bList = Array.isArray(b[keyword]) ? (b[keyword] as unknown[]) : undefined;
    const cList = Array.isArray(c[keyword]) ? (c[keyword] as unknown[]) : undefined;
    if (bList === undefined && cList === undefined) continue;
    if (bList?.length !== cList?.length || bList === undefined || cList === undefined) {
      report(`${at}${pointer(keyword)}`, `${keyword} changed`);
      continue;
    }
    bList.forEach((member, index) => {
      compareSchemas(
        { document: base.document, schema: member },
        { document: current.document, schema: cList[index] },
        `${at}${pointer(keyword)}/${String(index)}`,
        direction,
        report,
        depth + 1,
      );
    });
  }
}

function jsonSchema(container: unknown): unknown {
  if (!isRecord(container) || !isRecord(container.content)) return undefined;
  const media = container.content['application/json'];
  return isRecord(media) ? media.schema : undefined;
}

function responses(operation: unknown): Record<string, unknown> {
  return isRecord(operation) && isRecord(operation.responses) ? operation.responses : {};
}

/** The scheme names an operation accepts; `undefined` when it declares none (an older document). */
function schemesOf(operation: unknown): Set<string> | undefined {
  if (!isRecord(operation) || !Array.isArray(operation.security)) return undefined;
  const names = new Set<string>();
  for (const requirement of operation.security as unknown[]) {
    if (isRecord(requirement)) for (const name of Object.keys(requirement)) names.add(name);
  }
  return names;
}

interface Parameter {
  readonly key: string;
  readonly required: boolean;
  readonly schema: unknown;
}

/** The parameters of an operation, the path item's included, keyed by `in` and `name`. */
function parametersOf(item: unknown, operation: unknown): Map<string, Parameter> {
  const found = new Map<string, Parameter>();
  for (const list of [
    isRecord(item) ? item.parameters : undefined,
    isRecord(operation) ? operation.parameters : undefined,
  ]) {
    if (!Array.isArray(list)) continue;
    for (const parameter of list as unknown[]) {
      if (
        !isRecord(parameter) ||
        typeof parameter.name !== 'string' ||
        typeof parameter.in !== 'string'
      )
        continue;
      found.set(`${parameter.in}:${parameter.name}`, {
        key: `${parameter.in} parameter "${parameter.name}"`,
        required: parameter.required === true,
        schema: parameter.schema,
      });
    }
  }
  return found;
}

/**
 * The breaking-change rules of decision D6, applied to the last accepted contract and the current
 * one: a removed path, operation, component schema or response status; a changed operation id; a
 * success status changed; an operation that newly requires a credential or no longer accepts a
 * scheme it did; a parameter removed, made required or added as required; a request body added as
 * required or removed; and the schema changes `compareSchemas` names, all reported as `OAS_BREAKING`.
 * Additive changes pass. The remedy for a finding is a new versioned path or contract version (API &
 * Contract Specification section 31), never an exemption.
 */
export function compareContracts(baseline: unknown, current: unknown): ContractFinding[] {
  const findings: ContractFinding[] = [];
  const report: Report = (at, message) => {
    findings.push({ code: 'OAS_BREAKING', pointer: at, message });
  };
  const basePaths = isRecord(baseline) && isRecord(baseline.paths) ? baseline.paths : {};
  const currPaths = isRecord(current) && isRecord(current.paths) ? current.paths : {};
  for (const [path, baseItem] of Object.entries(basePaths)) {
    const at = pointer('paths', path);
    const currItem = currPaths[path];
    if (!isRecord(currItem)) {
      report(at, 'path removed');
      continue;
    }
    if (!isRecord(baseItem)) continue;
    for (const method of OPERATION_METHODS) {
      const baseOp = baseItem[method];
      if (baseOp === undefined) continue;
      const opAt = `${at}${pointer(method)}`;
      const currOp = currItem[method];
      if (!isRecord(currOp) || !isRecord(baseOp)) {
        if (currOp === undefined) report(opAt, 'operation removed');
        continue;
      }
      if (baseOp.operationId !== currOp.operationId)
        report(`${opAt}/operationId`, 'operationId changed');
      const baseSchemes = schemesOf(baseOp);
      const currSchemes = schemesOf(currOp);
      if (baseSchemes !== undefined && currSchemes !== undefined) {
        if (baseSchemes.size === 0 && currSchemes.size > 0)
          report(`${opAt}/security`, 'an anonymous operation now requires a credential');
        for (const scheme of baseSchemes)
          if (!currSchemes.has(scheme))
            report(`${opAt}/security`, `security scheme "${scheme}" is no longer accepted`);
      }
      const baseParameters = parametersOf(baseItem, baseOp);
      const currParameters = parametersOf(currItem, currOp);
      for (const [key, parameter] of baseParameters) {
        const now = currParameters.get(key);
        if (now === undefined) {
          report(`${opAt}/parameters`, `${parameter.key} removed`);
          continue;
        }
        if (!parameter.required && now.required)
          report(`${opAt}/parameters`, `${parameter.key} became required`);
        compareSchemas(
          { document: baseline, schema: parameter.schema },
          { document: current, schema: now.schema },
          `${opAt}/parameters/${key}`,
          'request',
          report,
        );
      }
      for (const [key, parameter] of currParameters) {
        if (!baseParameters.has(key) && parameter.required)
          report(`${opAt}/parameters`, `a required ${parameter.key} was added`);
      }
      if (baseOp.requestBody !== undefined) {
        if (currOp.requestBody === undefined) report(`${opAt}/requestBody`, 'request body removed');
        else {
          compareSchemas(
            { document: baseline, schema: jsonSchema(baseOp.requestBody) },
            { document: current, schema: jsonSchema(currOp.requestBody) },
            `${opAt}/requestBody/content/application~1json/schema`,
            'request',
            report,
          );
        }
      } else if (isRecord(currOp.requestBody) && currOp.requestBody.required === true) {
        report(`${opAt}/requestBody`, 'a required request body was added');
      }
      const baseResponses = responses(baseOp);
      const currResponses = responses(currOp);
      for (const [status, baseResponse] of Object.entries(baseResponses)) {
        const resAt = `${opAt}/responses${pointer(status)}`;
        if (!(status in currResponses)) {
          report(resAt, 'response status removed');
          continue;
        }
        if (status.startsWith('2')) {
          compareSchemas(
            { document: baseline, schema: jsonSchema(baseResponse) },
            { document: current, schema: jsonSchema(currResponses[status]) },
            `${resAt}/content/application~1json/schema`,
            'response',
            report,
          );
        }
      }
    }
  }
  const baseSchemas = componentSchemas(baseline);
  const currSchemas = componentSchemas(current);
  for (const name of Object.keys(baseSchemas)) {
    if (!(name in currSchemas))
      report(pointer('components', 'schemas', name), 'component schema removed');
  }
  // Error responses are shared components: compare the envelope as every client reads it.
  for (const name of SHARED_RESPONSE_SCHEMAS) {
    if (!(name in baseSchemas) || !(name in currSchemas)) continue;
    compareSchemas(
      { document: baseline, schema: baseSchemas[name] },
      { document: current, schema: currSchemas[name] },
      pointer('components', 'schemas', name),
      'response',
      report,
    );
  }
  return findings;
}
