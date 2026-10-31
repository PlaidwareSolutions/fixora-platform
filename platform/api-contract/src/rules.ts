import { isRecord } from '@fixora/shared-types';

import { type ContractFinding, type ContractFindingCode, pointer } from './errors.js';

/** The methods an operation may use, as the router of FIX-API-001 declares them. */
export const OPERATION_METHODS = Object.freeze(['get', 'post', 'put', 'patch', 'delete'] as const);
export type OperationMethod = (typeof OPERATION_METHODS)[number];

/** The namespaces a path may lie under (API & Contract Specification section 2; Initial Deployment Specification sections 26 and 49). */
export const PATH_PREFIXES = Object.freeze(['/api/v1', '/health', '/webhooks'] as const);

/** The statuses an error response may carry (API & Contract Specification section 7; `@fixora/platform-errors`). */
export const ERROR_STATUSES = Object.freeze([
  '400',
  '401',
  '403',
  '404',
  '409',
  '422',
  '429',
  '500',
  '502',
  '503',
] as const);

/** The component schema every error response carries (section 6), and the envelope parts exempt from DTO naming. */
export const ERROR_ENVELOPE_SCHEMA = 'ErrorEnvelope';
export const ENVELOPE_SCHEMAS: ReadonlySet<string> = new Set([
  ERROR_ENVELOPE_SCHEMA,
  'ErrorBody',
  'ResponseMeta',
]);

const LITERAL_SEGMENT = /^[a-z0-9][a-z0-9-]*$/;
const PARAM_SEGMENT = /^\{[a-z][A-Za-z0-9_]*\}$/;
const OPERATION_ID = /^[a-zA-Z][A-Za-z0-9_.-]{0,127}$/;
const OPENAPI_VERSION = /^3\.1\.\d+$/;
const ROOT_KEYS: ReadonlySet<string> = new Set(['openapi', 'info', 'paths', 'components', 'tags']);
const INFO_KEYS: ReadonlySet<string> = new Set(['title', 'version', 'description', 'summary']);
const COMPONENT_KEYS: ReadonlySet<string> = new Set([
  'schemas',
  'responses',
  'parameters',
  'requestBodies',
  'securitySchemes',
]);
const PATH_ITEM_KEYS: ReadonlySet<string> = new Set([
  ...OPERATION_METHODS,
  'summary',
  'description',
  'parameters',
]);
const OPERATION_KEYS: ReadonlySet<string> = new Set([
  'operationId',
  'summary',
  'description',
  'tags',
  'security',
  'parameters',
  'requestBody',
  'responses',
  'deprecated',
]);

/** A summary of one operation, the shape `contracts/generated/api/operations.json` carries. */
export interface OperationSummary {
  readonly operationId: string;
  readonly method: Uppercase<OperationMethod>;
  readonly path: string;
  /** The security scheme names the operation accepts; empty for an anonymous operation. */
  readonly security: readonly string[];
}

export interface DocumentAnalysis {
  readonly findings: readonly ContractFinding[];
  readonly operations: readonly OperationSummary[];
}

function underPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

/** Reads a local `$ref` into its component kind and name, or `undefined` when it is not one. */
export function parseRef(
  ref: string,
): { readonly kind: string; readonly name: string } | undefined {
  const match = /^#\/components\/([A-Za-z]+)\/([^/]+)$/.exec(ref);
  if (match === null) return undefined;
  return { kind: match[1] ?? '', name: match[2] ?? '' };
}

/**
 * Checks the parsed document against the rules of decision D4 and summarises its operations. Pure:
 * it reads the object and reports; it never throws for a malformed document, every problem being a
 * finding. The structural subset it accepts is the one the pipeline and the router understand; a
 * document feature outside it is `OAS_SHAPE`, so nothing passes unread.
 */
export function analyseDocument(raw: unknown): DocumentAnalysis {
  const findings: ContractFinding[] = [];
  const operations: OperationSummary[] = [];
  const finding = (code: ContractFindingCode, at: string, message: string): void => {
    findings.push({ code, pointer: at, message });
  };
  if (!isRecord(raw)) {
    finding('OAS_SYNTAX', '/', 'the document must be a mapping');
    return { findings, operations };
  }
  for (const key of Object.keys(raw)) {
    if (!ROOT_KEYS.has(key)) {
      finding(
        'OAS_SHAPE',
        pointer(key),
        key === 'servers'
          ? 'servers are deployment URLs and belong to the deployment requirements, not to the contract'
          : `unknown root key; the pipeline reads ${[...ROOT_KEYS].join(', ')}`,
      );
    }
  }
  if (typeof raw.openapi !== 'string' || !OPENAPI_VERSION.test(raw.openapi)) {
    finding('OAS_SYNTAX', '/openapi', 'openapi must be a 3.1.x version string');
  }
  const info = raw.info;
  if (!isRecord(info) || typeof info.title !== 'string' || typeof info.version !== 'string') {
    finding('OAS_SYNTAX', '/info', 'info must be a mapping with string title and version');
  } else {
    for (const key of Object.keys(info)) {
      if (!INFO_KEYS.has(key)) finding('OAS_SHAPE', pointer('info', key), 'unknown info key');
    }
  }
  const components = raw.components;
  const componentNames = new Map<string, Set<string>>();
  if (components !== undefined) {
    if (!isRecord(components)) {
      finding('OAS_SHAPE', '/components', 'components must be a mapping');
    } else {
      for (const [kind, entries] of Object.entries(components)) {
        if (!COMPONENT_KEYS.has(kind)) {
          finding('OAS_SHAPE', pointer('components', kind), 'unknown components key');
          continue;
        }
        if (!isRecord(entries)) {
          finding(
            'OAS_SHAPE',
            pointer('components', kind),
            'must be a mapping of named components',
          );
          continue;
        }
        componentNames.set(kind, new Set(Object.keys(entries)));
      }
    }
  }
  const schemas = componentNames.get('schemas') ?? new Set<string>();
  const securitySchemes = componentNames.get('securitySchemes') ?? new Set<string>();
  if (!schemas.has(ERROR_ENVELOPE_SCHEMA)) {
    finding(
      'OAS_ERROR_RESPONSE',
      pointer('components', 'schemas', ERROR_ENVELOPE_SCHEMA),
      'the standard error envelope schema must be declared (API & Contract Specification section 6)',
    );
  }

  // Every `$ref` anywhere is a local reference to an existing component.
  const walkRefs = (value: unknown, at: string): void => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        walkRefs(item, `${at}/${String(index)}`);
      });
      return;
    }
    if (!isRecord(value)) return;
    for (const [key, entry] of Object.entries(value)) {
      const here = `${at}${pointer(key)}`;
      if (key === '$ref') {
        if (typeof entry !== 'string') {
          finding('OAS_REF', here, '$ref must be a string');
          continue;
        }
        const parsed = parseRef(entry);
        if (parsed === undefined) {
          finding(
            'OAS_REF',
            here,
            'only local references of the form #/components/<kind>/<name> are allowed',
          );
        } else if (!componentNames.get(parsed.kind)?.has(parsed.name)) {
          finding(
            'OAS_REF',
            here,
            `references an undeclared component ${parsed.kind}/${parsed.name}`,
          );
        }
        continue;
      }
      walkRefs(entry, here);
    }
  };
  walkRefs(raw, '');

  const paths = raw.paths;
  if (!isRecord(paths)) {
    finding('OAS_SYNTAX', '/paths', 'paths must be a mapping');
    return { findings, operations };
  }
  const operationIds = new Map<string, string>();
  for (const [path, item] of Object.entries(paths)) {
    const at = pointer('paths', path);
    checkPath(path, at, finding);
    if (!isRecord(item)) {
      finding('OAS_SHAPE', at, 'a path item must be a mapping');
      continue;
    }
    for (const key of Object.keys(item)) {
      if (!PATH_ITEM_KEYS.has(key))
        finding(
          'OAS_SHAPE',
          `${at}${pointer(key)}`,
          'unknown path item key; methods are get, post, put, patch, delete',
        );
    }
    for (const method of OPERATION_METHODS) {
      const operation = item[method];
      if (operation === undefined) continue;
      const opAt = `${at}${pointer(method)}`;
      if (!isRecord(operation)) {
        finding('OAS_SHAPE', opAt, 'an operation must be a mapping');
        continue;
      }
      for (const key of Object.keys(operation)) {
        if (!OPERATION_KEYS.has(key))
          finding('OAS_SHAPE', `${opAt}${pointer(key)}`, 'unknown operation key');
      }
      const operationId = operation.operationId;
      let id = '';
      if (typeof operationId !== 'string' || !OPERATION_ID.test(operationId)) {
        finding(
          'OAS_OPERATION_ID',
          `${opAt}/operationId`,
          'operationId must start with a letter and contain letters, digits, ".", "_" or "-" (at most 128 characters)',
        );
      } else if (operationIds.has(operationId)) {
        finding(
          'OAS_OPERATION_ID',
          `${opAt}/operationId`,
          `operationId "${operationId}" is also declared at ${operationIds.get(operationId) ?? ''}`,
        );
      } else {
        operationIds.set(operationId, opAt);
        id = operationId;
      }
      const security = checkSecurity(
        operation.security,
        `${opAt}/security`,
        securitySchemes,
        finding,
      );
      checkRequestBody(operation.requestBody, `${opAt}/requestBody`, finding);
      checkResponses(operation.responses, `${opAt}/responses`, finding);
      if (id !== '') {
        operations.push(
          Object.freeze({
            operationId: id,
            method: method.toUpperCase() as Uppercase<OperationMethod>,
            path,
            security: Object.freeze(security),
          }),
        );
      }
    }
  }
  operations.sort((a, b) =>
    a.path === b.path ? a.method.localeCompare(b.method) : a.path.localeCompare(b.path),
  );
  return { findings, operations };
}

type Report = (code: ContractFindingCode, at: string, message: string) => void;

function checkPath(path: string, at: string, finding: Report): void {
  if (!path.startsWith('/') || (path.length > 1 && path.endsWith('/'))) {
    finding('OAS_PATH', at, 'a path is absolute and has no trailing slash');
    return;
  }
  if (!PATH_PREFIXES.some((prefix) => underPrefix(path, prefix))) {
    finding('OAS_PATH', at, `a path lies under ${PATH_PREFIXES.join(', ')}`);
  }
  const names = new Set<string>();
  for (const segment of path.slice(1).split('/')) {
    if (PARAM_SEGMENT.test(segment)) {
      if (names.has(segment)) finding('OAS_PATH', at, `parameter ${segment} is declared twice`);
      names.add(segment);
    } else if (!LITERAL_SEGMENT.test(segment)) {
      finding(
        'OAS_PATH',
        at,
        `segment "${segment}" is neither lower-case letters, digits and hyphens nor a {param}`,
      );
    }
  }
}

/** Returns the scheme names an operation accepts; `[]` for an explicitly anonymous one. */
function checkSecurity(
  security: unknown,
  at: string,
  schemes: ReadonlySet<string>,
  finding: Report,
): string[] {
  if (security === undefined) {
    finding(
      'OAS_SECURITY',
      at,
      'every operation declares security explicitly: [] for anonymous, or the schemes it accepts',
    );
    return [];
  }
  if (!Array.isArray(security)) {
    finding('OAS_SECURITY', at, 'security must be an array of requirement objects');
    return [];
  }
  const names: string[] = [];
  security.forEach((requirement: unknown, index) => {
    if (!isRecord(requirement)) {
      finding(
        'OAS_SECURITY',
        `${at}/${String(index)}`,
        'a security requirement is a mapping of scheme name to scopes',
      );
      return;
    }
    for (const [name, scopes] of Object.entries(requirement)) {
      if (!schemes.has(name))
        finding(
          'OAS_SECURITY',
          `${at}/${String(index)}${pointer(name)}`,
          `security scheme "${name}" is not declared under components.securitySchemes`,
        );
      if (!Array.isArray(scopes))
        finding(
          'OAS_SECURITY',
          `${at}/${String(index)}${pointer(name)}`,
          'scopes must be an array',
        );
      if (!names.includes(name)) names.push(name);
    }
  });
  return names.sort();
}

function refName(schema: unknown): string | undefined {
  if (!isRecord(schema) || typeof schema.$ref !== 'string') return undefined;
  return parseRef(schema.$ref)?.name;
}

function jsonSchemaOf(
  content: unknown,
  at: string,
  finding: Report,
): { schema: unknown; at: string } | undefined {
  if (!isRecord(content)) {
    finding('OAS_SHAPE', at, 'content must be a mapping of media types');
    return undefined;
  }
  const keys = Object.keys(content);
  if (keys.length !== 1 || keys[0] !== 'application/json') {
    finding('OAS_SHAPE', at, 'the API speaks application/json only');
    return undefined;
  }
  const media = content['application/json'];
  if (!isRecord(media) || media.schema === undefined) {
    finding('OAS_SHAPE', `${at}${pointer('application/json')}`, 'a media type declares a schema');
    return undefined;
  }
  return { schema: media.schema, at: `${at}${pointer('application/json', 'schema')}` };
}

function checkRequestBody(body: unknown, at: string, finding: Report): void {
  if (body === undefined) return;
  if (!isRecord(body)) {
    finding('OAS_SHAPE', at, 'requestBody must be a mapping');
    return;
  }
  if (body.required !== true)
    finding('OAS_SHAPE', `${at}/required`, 'a request body the API reads is required: true');
  const found = jsonSchemaOf(body.content, `${at}/content`, finding);
  if (found === undefined) return;
  const name = refName(found.schema);
  if (name === undefined) {
    finding(
      'OAS_DTO_NAME',
      found.at,
      'a request body schema is a $ref to a named *Request component (API & Contract Specification section 25)',
    );
  } else if (!name.endsWith('Request')) {
    finding('OAS_DTO_NAME', found.at, `request schema "${name}" must end with Request`);
  }
}

function checkResponses(responses: unknown, at: string, finding: Report): void {
  if (!isRecord(responses) || Object.keys(responses).length === 0) {
    finding('OAS_SHAPE', at, 'responses must be a non-empty mapping of status codes');
    return;
  }
  for (const [status, response] of Object.entries(responses)) {
    const here = `${at}${pointer(status)}`;
    if (!/^[1-5]\d\d$/.test(status)) {
      finding(
        'OAS_SHAPE',
        here,
        'a response key is a three-digit status; default and ranges are not used',
      );
      continue;
    }
    if (isRecord(response) && typeof response.$ref === 'string') {
      // A reusable response from components.responses; its own body is checked where it is declared.
      if (!status.startsWith('2') && !ERROR_STATUSES.some((s) => s === status)) {
        finding(
          'OAS_ERROR_RESPONSE',
          here,
          `status ${status} is not a permitted error status (section 7)`,
        );
      }
      continue;
    }
    if (!isRecord(response) || typeof response.description !== 'string') {
      finding('OAS_SHAPE', here, 'a response is a mapping with a description');
      continue;
    }
    if (status.startsWith('2')) {
      if (status === '204') {
        if (response.content !== undefined)
          finding('OAS_SHAPE', `${here}/content`, 'a 204 response has no content');
        continue;
      }
      const found = jsonSchemaOf(response.content, `${here}/content`, finding);
      if (found === undefined) continue;
      checkSuccessSchema(found.schema, found.at, finding);
      continue;
    }
    if (!ERROR_STATUSES.some((s) => s === status)) {
      finding(
        'OAS_ERROR_RESPONSE',
        here,
        `status ${status} is not a permitted error status (section 7)`,
      );
    }
    const found = jsonSchemaOf(response.content, `${here}/content`, finding);
    if (found === undefined) continue;
    if (refName(found.schema) !== ERROR_ENVELOPE_SCHEMA) {
      finding(
        'OAS_ERROR_RESPONSE',
        found.at,
        `an error response carries the ${ERROR_ENVELOPE_SCHEMA} schema (section 6)`,
      );
    }
  }
}

/** A success body is the `{ data, meta }` envelope with `data` a named *Response component, or a `*Response` component itself. */
function checkSuccessSchema(schema: unknown, at: string, finding: Report): void {
  const direct = refName(schema);
  if (direct !== undefined) {
    if (!direct.endsWith('Response'))
      finding('OAS_DTO_NAME', at, `response schema "${direct}" must end with Response`);
    return;
  }
  if (!isRecord(schema) || !isRecord(schema.properties) || !isRecord(schema.properties.data)) {
    finding(
      'OAS_DTO_NAME',
      at,
      'a success body is the { data, meta } envelope (section 5) whose data is a named *Response component, or a *Response component',
    );
    return;
  }
  const data = refName(schema.properties.data);
  if (data === undefined) {
    finding(
      'OAS_DTO_NAME',
      `${at}/properties/data`,
      'data is a $ref to a named *Response component',
    );
  } else if (!data.endsWith('Response')) {
    finding(
      'OAS_DTO_NAME',
      `${at}/properties/data`,
      `response schema "${data}" must end with Response`,
    );
  }
}

/** Checks the reusable error responses under `components.responses`: each is a permitted status with the envelope. */
export function analyseComponentResponses(raw: unknown): ContractFinding[] {
  const findings: ContractFinding[] = [];
  if (!isRecord(raw) || !isRecord(raw.components) || !isRecord(raw.components.responses))
    return findings;
  const finding: Report = (code, at, message) => {
    findings.push({ code, pointer: at, message });
  };
  for (const [name, response] of Object.entries(raw.components.responses)) {
    const at = pointer('components', 'responses', name);
    if (!isRecord(response) || typeof response.description !== 'string') {
      finding('OAS_SHAPE', at, 'a reusable response is a mapping with a description');
      continue;
    }
    const found = jsonSchemaOf(response.content, `${at}/content`, finding);
    if (found !== undefined && refName(found.schema) !== ERROR_ENVELOPE_SCHEMA) {
      finding(
        'OAS_ERROR_RESPONSE',
        found.at,
        `a reusable response carries the ${ERROR_ENVELOPE_SCHEMA} schema; success bodies are declared on their operations`,
      );
    }
  }
  return findings;
}
