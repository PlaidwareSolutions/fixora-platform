import { execFileSync } from 'node:child_process';

import { isRecord } from '@fixora/shared-types';

import { type ContractFinding, pointer } from './errors.js';
import { OPERATION_METHODS, parseRef } from './rules.js';

/** Where the last accepted contract is read from: the generated JSON on the main branch. */
export const DEFAULT_BASELINE_REF = 'origin/main';
export const BASELINE_PATH = 'contracts/generated/api/openapi.json';

export type BaselineOutcome =
  | { readonly kind: 'document'; readonly document: unknown }
  | { readonly kind: 'absent'; readonly reason: string }
  | { readonly kind: 'unreadable'; readonly reason: string };

/**
 * Reads the last accepted contract through `git show <ref>:<path>`. `absent` when the reference
 * exists but the file is not in it yet (the pipeline's own introduction); `unreadable` when git or
 * the reference is not available, which the validation fails closed on rather than skipping the
 * breaking-change check silently.
 */
export function readBaseline(
  repositoryRoot: string,
  ref: string = DEFAULT_BASELINE_REF,
): BaselineOutcome {
  let text: string;
  try {
    text = execFileSync('git', ['show', `${ref}:${BASELINE_PATH}`], {
      cwd: repositoryRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    const stderr = (error as { stderr?: unknown }).stderr;
    const detail = typeof stderr === 'string' ? stderr.trim() : '';
    if (/exists on disk, but not in|does not exist in|path .* does not exist/.test(detail)) {
      return { kind: 'absent', reason: `${ref} has no ${BASELINE_PATH}` };
    }
    return {
      kind: 'unreadable',
      reason:
        detail === '' ? `git show ${ref}:${BASELINE_PATH} failed` : (detail.split('\n')[0] ?? ''),
    };
  }
  try {
    return { kind: 'document', document: JSON.parse(text) as unknown };
  } catch {
    return { kind: 'unreadable', reason: `${ref}:${BASELINE_PATH} is not valid JSON` };
  }
}

type Report = (at: string, message: string) => void;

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

/**
 * Compares two schemas as a client would experience them. `request`: what the client sends, so a
 * removed property, a new required property, a changed type or a removed enum value breaks it.
 * `response`: what the client reads, so a removed property, a changed type, a property no longer
 * required or a new enum value breaks it. Recurses through properties and items.
 */
function compareSchemas(
  base: { document: unknown; schema: unknown },
  current: { document: unknown; schema: unknown },
  at: string,
  direction: 'request' | 'response',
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
  if (isRecord(b) && isRecord(c)) {
    if (Array.isArray(b.enum)) {
      const before = new Set(b.enum.map(String));
      const after = new Set(Array.isArray(c.enum) ? c.enum.map(String) : []);
      if (direction === 'request') {
        for (const value of before)
          if (!after.has(value)) report(`${at}/enum`, 'a value a client may send was removed');
      } else {
        for (const value of after)
          if (!before.has(value)) report(`${at}/enum`, 'a value a client may not know was added');
      }
    }
    const bProps = isRecord(b.properties) ? b.properties : {};
    const cProps = isRecord(c.properties) ? c.properties : {};
    const bRequired = new Set(Array.isArray(b.required) ? b.required.map(String) : []);
    const cRequired = new Set(Array.isArray(c.required) ? c.required.map(String) : []);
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
    if (b.items !== undefined && c.items !== undefined) {
      compareSchemas(
        { document: base.document, schema: b.items },
        { document: current.document, schema: c.items },
        `${at}/items`,
        direction,
        report,
        depth + 1,
      );
    }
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

/**
 * The breaking-change rules of decision D6, applied to the last accepted contract and the current
 * one: a removed path, operation, component schema or response status, a changed operation id, and
 * the schema changes `compareSchemas` names, reported as `OAS_BREAKING`. Additive changes pass.
 * The remedy for a finding is a new versioned path or contract version (API & Contract Specification
 * section 31), never an exemption.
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
      if (baseOp.operationId !== currOp.operationId) {
        report(`${opAt}/operationId`, 'operationId changed');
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
  return findings;
}
