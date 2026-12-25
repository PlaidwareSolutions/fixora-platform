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

/**
 * The grammar of a path and an operation id, the same as the router of FIX-API-001 declares (a
 * parameter is `{name}` here and `:name` there); `apps/api`'s contract test asserts the two agree.
 */
export const CONTRACT_GRAMMAR = Object.freeze({
  literalSegment: /^[a-z0-9][a-z0-9-]*$/,
  parameterName: /^[a-z][A-Za-z0-9_]*$/,
  operationId: /^[a-zA-Z][A-Za-z0-9_.-]{0,127}$/,
});
const LITERAL_SEGMENT = CONTRACT_GRAMMAR.literalSegment;
const PARAM_SEGMENT = /^\{([a-z][A-Za-z0-9_]*)\}$/;
const OPERATION_ID = CONTRACT_GRAMMAR.operationId;
/** The header of an idempotent operation (API & Contract Specification section 4; FIX-API-003). */
const IDEMPOTENCY_KEY_HEADER = 'idempotency-key';
const PARAMETER_LOCATIONS: ReadonlySet<string> = new Set(['path', 'query', 'header']);
const PARAMETER_KEYS: ReadonlySet<string> = new Set([
  'name',
  'in',
  'required',
  'description',
  'schema',
  'deprecated',
]);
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
  'x-fixora-stream',
  'x-fixora-single-attempt',
  'x-fixora-error-codes',
]);

/**
 * The grammar of a stable error code (FIX-PLAT-003, `@fixora/platform-errors`): upper-case letters
 * and digits in underscore-separated segments, starting with a letter. Repeated here because this
 * package reads a document and depends on no error definition.
 */
const ERROR_CODE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;

/** A summary of one operation, the shape `contracts/generated/api/operations.json` carries. */
export interface OperationSummary {
  readonly operationId: string;
  readonly method: Uppercase<OperationMethod>;
  readonly path: string;
  /** The security scheme names the operation accepts; empty for an anonymous operation. */
  readonly security: readonly string[];
  /** Whether the operation requires the `Idempotency-Key` header (FIX-API-003). */
  readonly idempotent: boolean;
  /** Whether the request body requires `expected_version` (FIX-API-004). */
  readonly versioned: boolean;
  /** Whether the operation is a status stream, `x-fixora-stream: sse` (FIX-API-006). */
  readonly stream: boolean;
  /** Set when no client may repeat it by itself, `x-fixora-single-attempt: true` (FIX-DIAG-013). */
  readonly singleAttempt?: true;
  /**
   * The error codes the operation publishes, `x-fixora-error-codes` (FIX-ID-002 D13), in code-point
   * order; empty when the operation declares none.
   */
  readonly errorCodes: readonly string[];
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
  const shapes = new Map<string, string>();
  for (const [path, item] of Object.entries(paths)) {
    const at = pointer('paths', path);
    checkPath(path, at, finding);
    const shape = path.replace(/\{[^}]*\}/g, '{}');
    const sameShape = shapes.get(shape);
    if (sameShape !== undefined)
      finding('OAS_PATH', at, `the same path as ${sameShape} with other parameter names`);
    else shapes.set(shape, path);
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
      const idempotent = checkParameters(
        path,
        item.parameters,
        operation.parameters,
        at,
        opAt,
        finding,
      );
      const versioned = requiresExpectedVersion(raw, operation.requestBody);
      if (versioned && !(isRecord(operation.responses) && '409' in operation.responses)) {
        finding(
          'OAS_ERROR_RESPONSE',
          `${opAt}/responses`,
          'a versioned operation (its request requires expected_version) declares the 409 conflict response (FIX-API-004)',
        );
      }
      if (idempotent && (method === 'get' || security.length === 0)) {
        finding(
          'OAS_SHAPE',
          `${opAt}/parameters`,
          'only an authenticated POST, PUT, PATCH or DELETE operation is idempotent (FIX-API-003)',
        );
      }
      const errorCodes = checkErrorCodes(
        operation['x-fixora-error-codes'],
        `${opAt}/x-fixora-error-codes`,
        finding,
      );
      const stream = operation['x-fixora-stream'] !== undefined;
      if (stream)
        checkStreamOperation(method, path, security, idempotent, operation, opAt, finding);
      const singleAttempt = operation['x-fixora-single-attempt'];
      if (singleAttempt !== undefined && (singleAttempt !== true || !idempotent)) {
        finding(
          'OAS_SHAPE',
          `${opAt}/x-fixora-single-attempt`,
          'x-fixora-single-attempt is true when present, on an operation that takes an Idempotency-Key (FIX-DIAG-013)',
        );
      }
      if (path === '/webhooks' || path.startsWith('/webhooks/')) {
        checkWebhookOperation(method, security, idempotent, operation, opAt, finding);
      } else {
        checkRequestBody(operation.requestBody, `${opAt}/requestBody`, finding);
      }
      checkResponses(operation.responses, `${opAt}/responses`, finding, stream);
      if (id !== '') {
        operations.push(
          Object.freeze({
            operationId: id,
            method: method.toUpperCase() as Uppercase<OperationMethod>,
            path,
            security: Object.freeze(security),
            idempotent,
            versioned,
            stream,
            ...(singleAttempt === true ? { singleAttempt } : {}),
            errorCodes: Object.freeze(errorCodes),
          }),
        );
      }
    }
  }
  operations.sort((a, b) =>
    a.path === b.path ? compare(a.method, b.method) : compare(a.path, b.path),
  );
  return { findings, operations };
}

type Report = (code: ContractFindingCode, at: string, message: string) => void;

/** Code-point order, so a generated artefact sorts the same on every machine (decision D5). */
function compare(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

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

/** The `{param}` names a path declares, in order. */
function pathParameterNames(path: string): string[] {
  return path
    .slice(1)
    .split('/')
    .map((segment) => PARAM_SEGMENT.exec(segment)?.[1])
    .filter((name): name is string => name !== undefined);
}

/**
 * The parameters of an operation (the path item's and its own): each is a mapping with `name`, an
 * `in` of path, query or header, a `schema`, a boolean `required` that is true for a path parameter;
 * every `{param}` of the path is declared as a path parameter exactly once, and no path parameter is
 * declared that the path does not carry. Cookie parameters have no place in this API.
 */
function checkParameters(
  path: string,
  itemParameters: unknown,
  operationParameters: unknown,
  itemAt: string,
  opAt: string,
  finding: Report,
): boolean {
  const declared = new Map<string, string>();
  let idempotent = false;
  const lists: readonly [unknown, string][] = [
    [itemParameters, `${itemAt}/parameters`],
    [operationParameters, `${opAt}/parameters`],
  ];
  for (const [list, at] of lists) {
    if (list === undefined) continue;
    if (!Array.isArray(list)) {
      finding('OAS_SHAPE', at, 'parameters must be an array of parameter objects');
      continue;
    }
    (list as unknown[]).forEach((parameter, index) => {
      const here = `${at}/${String(index)}`;
      if (!isRecord(parameter)) {
        finding('OAS_SHAPE', here, 'a parameter is a mapping');
        return;
      }
      for (const key of Object.keys(parameter)) {
        if (!PARAMETER_KEYS.has(key))
          finding('OAS_SHAPE', `${here}${pointer(key)}`, 'unknown parameter key');
      }
      const name = parameter.name;
      const location = parameter.in;
      if (typeof name !== 'string' || name === '') {
        finding('OAS_SHAPE', `${here}/name`, 'a parameter has a non-empty name');
        return;
      }
      if (typeof location !== 'string' || !PARAMETER_LOCATIONS.has(location)) {
        finding('OAS_SHAPE', `${here}/in`, 'a parameter is in path, query or header');
        return;
      }
      if (parameter.schema === undefined)
        finding('OAS_SHAPE', `${here}/schema`, 'a parameter declares a schema');
      if (parameter.required !== undefined && typeof parameter.required !== 'boolean') {
        finding('OAS_SHAPE', `${here}/required`, 'required must be a boolean');
      }
      if (
        location === 'header' &&
        name.toLowerCase() === IDEMPOTENCY_KEY_HEADER &&
        at === `${itemAt}/parameters`
      ) {
        finding(
          'OAS_SHAPE',
          `${here}/name`,
          'the Idempotency-Key header is declared on the idempotent operation, not on the path item it shares with other methods',
        );
      }
      if (location === 'header' && name.toLowerCase() === IDEMPOTENCY_KEY_HEADER) {
        // FIX-API-003: an idempotent operation requires the key; an optional key is never served.
        if (parameter.required !== true) {
          finding(
            'OAS_SHAPE',
            `${here}/required`,
            'the Idempotency-Key header of an idempotent operation is required: true',
          );
        } else {
          idempotent = true;
        }
      }
      if (location === 'path') {
        if (parameter.required !== true)
          finding('OAS_SHAPE', `${here}/required`, 'a path parameter is required: true');
        if (!CONTRACT_GRAMMAR.parameterName.test(name))
          finding('OAS_PATH', `${here}/name`, 'a path parameter name follows the {param} grammar');
        if (declared.has(name))
          finding('OAS_SHAPE', `${here}/name`, `path parameter "${name}" is declared twice`);
        declared.set(name, here);
      }
    });
  }
  const carried = pathParameterNames(path);
  for (const name of carried) {
    if (!declared.has(name))
      finding('OAS_SHAPE', `${opAt}/parameters`, `path parameter "{${name}}" is not declared`);
  }
  for (const [name, here] of declared) {
    if (!carried.includes(name))
      finding('OAS_SHAPE', `${here}/name`, `path parameter "${name}" is not in the path`);
  }
  return idempotent;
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
      'every operation declares security explicitly: [] for anonymous, or the scheme it requires',
    );
    return [];
  }
  if (!Array.isArray(security)) {
    finding('OAS_SECURITY', at, 'security must be an array of requirement objects');
    return [];
  }
  // The router knows exactly two forms: anonymous ([]) or one required scheme ([{ scheme: [] }]).
  // OpenAPI's optional form ([{ scheme: [] }, {}]) and alternatives would promise what it cannot serve.
  if (security.length > 1) {
    finding(
      'OAS_SECURITY',
      at,
      'an operation is anonymous ([]) or requires exactly one scheme; optional or alternative requirements are not served by the API',
    );
  }
  const names: string[] = [];
  (security as unknown[]).forEach((requirement, index) => {
    const here = `${at}/${String(index)}`;
    if (!isRecord(requirement)) {
      finding('OAS_SECURITY', here, 'a security requirement is a mapping of scheme name to scopes');
      return;
    }
    const entries = Object.entries(requirement);
    if (entries.length !== 1) {
      finding(
        'OAS_SECURITY',
        here,
        'a security requirement names exactly one scheme; use [] for an anonymous operation',
      );
    }
    for (const [name, scopes] of entries) {
      if (!schemes.has(name))
        finding(
          'OAS_SECURITY',
          `${here}${pointer(name)}`,
          `security scheme "${name}" is not declared under components.securitySchemes`,
        );
      if (!Array.isArray(scopes))
        finding('OAS_SECURITY', `${here}${pointer(name)}`, 'scopes must be an array');
      if (!names.includes(name)) names.push(name);
    }
  });
  return names.sort();
}

/** The component name of a `$ref` to `components/<kind>`, or `undefined` when the value is not such a reference. */
function refName(schema: unknown, kind = 'schemas'): string | undefined {
  if (!isRecord(schema) || typeof schema.$ref !== 'string') return undefined;
  const parsed = parseRef(schema.$ref);
  return parsed?.kind === kind ? parsed.name : undefined;
}

/** Reports a `$ref` used where a component of another kind belongs; true when it was one. */
function wrongKind(value: unknown, kind: string, at: string, finding: Report): boolean {
  if (!isRecord(value) || typeof value.$ref !== 'string') return false;
  const parsed = parseRef(value.$ref);
  if (parsed === undefined || parsed.kind === kind) return false;
  finding(
    'OAS_REF',
    `${at}/$ref`,
    `a reference here must point to components/${kind}, not components/${parsed.kind}`,
  );
  return true;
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

/**
 * Whether a request body's schema lists `expected_version` as required, itself or through an `allOf`
 * member, following `$ref`s to component schemas (each followed once, so a cycle ends).
 */
function requiresExpectedVersion(document: Record<string, unknown>, body: unknown): boolean {
  if (!isRecord(body) || !isRecord(body.content)) return false;
  const media = body.content['application/json'];
  const components = isRecord(document.components) ? document.components : undefined;
  const schemas = isRecord(components?.schemas) ? components.schemas : undefined;
  const followed = new Set<string>();
  const requires = (schema: unknown): boolean => {
    const name = refName(schema);
    if (name !== undefined) {
      if (followed.has(name)) return false;
      followed.add(name);
      return requires(schemas?.[name]);
    }
    if (!isRecord(schema)) return false;
    if (
      Array.isArray(schema.required) &&
      (schema.required as unknown[]).includes('expected_version')
    )
      return true;
    return Array.isArray(schema.allOf) && (schema.allOf as unknown[]).some(requires);
  };
  return isRecord(media) && requires(media.schema);
}

/**
 * A provider webhook (FIX-API-005, decision D9): a POST the server authenticates by verifying the
 * provider's signature, so `security: []`, with the 401 that a refused signature returns; never
 * idempotent (the provider's event id is its deduplication); and no request body schema, because the
 * provider defines the body and the server reads its raw bytes.
 */
function checkWebhookOperation(
  method: string,
  security: readonly string[],
  idempotent: boolean,
  operation: Record<string, unknown>,
  at: string,
  finding: Report,
): void {
  if (method !== 'post' || security.length !== 0 || idempotent) {
    finding(
      'OAS_SHAPE',
      at,
      'a webhook operation (under /webhooks) is a POST with security: [] (the server verifies the provider signature) and is not idempotent (FIX-API-005)',
    );
  }
  if (!(isRecord(operation.responses) && '401' in operation.responses)) {
    finding(
      'OAS_ERROR_RESPONSE',
      `${at}/responses`,
      'a webhook operation declares the 401 response of a refused signature (FIX-API-005)',
    );
  }
  if (operation.requestBody !== undefined) {
    finding(
      'OAS_SHAPE',
      `${at}/requestBody`,
      'a webhook operation describes no request body: the provider defines it and the server reads the raw bytes (FIX-API-005)',
    );
  }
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
  if (wrongKind(found.schema, 'schemas', found.at, finding)) return;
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

/**
 * The published error catalog of one operation (FIX-ID-002 D13): `x-fixora-error-codes`, when
 * present, is a non-empty list of distinct codes in the error-code grammar. Which codes an operation
 * lists, and that each is declared and answered with a declared status, is the deployable's contract
 * test; this rule checks the shape only. Returns the codes in code-point order, empty when absent or
 * malformed.
 */
function checkErrorCodes(value: unknown, at: string, finding: Report): string[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((code) => typeof code === 'string' && ERROR_CODE.test(code)) ||
    new Set(value).size !== value.length
  ) {
    finding(
      'OAS_SHAPE',
      at,
      'x-fixora-error-codes is a non-empty list of distinct error codes (upper-case segments joined by "_", FIX-ID-002)',
    );
    return [];
  }
  return [...(value as string[])].sort(compare);
}

/** The media type of a status stream's 200 response (FIX-API-006). */
const SSE_MEDIA_TYPE = 'text/event-stream';

/**
 * A status stream (FIX-API-006, decision D10): marked `x-fixora-stream: sse`, an authenticated GET
 * under `/api/v1` ending in `/events`, never idempotent, without a request body, declaring the 401,
 * 403 and 503 a refused or saturated stream returns; its 200 is `text/event-stream` (checked with the
 * responses).
 */
function checkStreamOperation(
  method: string,
  path: string,
  security: readonly string[],
  idempotent: boolean,
  operation: Record<string, unknown>,
  at: string,
  finding: Report,
): void {
  if (operation['x-fixora-stream'] !== 'sse') {
    finding(
      'OAS_SHAPE',
      `${at}/x-fixora-stream`,
      'x-fixora-stream is "sse" when present (FIX-API-006)',
    );
  }
  if (
    method !== 'get' ||
    !(path.startsWith('/api/v1/') && path.endsWith('/events')) ||
    security.length === 0 ||
    idempotent ||
    operation.requestBody !== undefined
  ) {
    finding(
      'OAS_SHAPE',
      at,
      'a stream operation is an authenticated GET under /api/v1 ending in /events, without a request body, never idempotent (FIX-API-006)',
    );
  }
  const responses = isRecord(operation.responses) ? operation.responses : {};
  if (!('200' in responses)) {
    finding(
      'OAS_SHAPE',
      `${at}/responses`,
      'a stream operation declares its 200 text/event-stream response (FIX-API-006)',
    );
  }
  for (const status of ['401', '403', '503'])
    if (!(status in responses)) {
      finding(
        'OAS_ERROR_RESPONSE',
        `${at}/responses`,
        `a stream operation declares the ${status} of a refused or saturated stream (FIX-API-006)`,
      );
    }
}

function checkResponses(responses: unknown, at: string, finding: Report, stream = false): void {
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
      // A reusable response from components.responses: an error envelope, checked where it is
      // declared. A success body is declared on its operation, never shared.
      if (wrongKind(response, 'responses', here, finding)) continue;
      if (status.startsWith('2')) {
        finding(
          'OAS_SHAPE',
          here,
          'a success response is declared on its operation; reusable responses are error envelopes',
        );
      } else if (!ERROR_STATUSES.some((s) => s === status)) {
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
    if (status.startsWith('2') && stream) {
      // a stream answers 200 with the event stream, whose events are described by the realtime package
      const content = response.content;
      if (
        status !== '200' ||
        !isRecord(content) ||
        Object.keys(content).join() !== SSE_MEDIA_TYPE
      ) {
        finding(
          'OAS_SHAPE',
          here,
          `a stream operation's only success is 200 with ${SSE_MEDIA_TYPE} content (FIX-API-006)`,
        );
      }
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
    if (wrongKind(found.schema, 'schemas', found.at, finding)) continue;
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
/**
 * A success body is the envelope the API always writes (section 5): `{ data, meta }`, both required,
 * `meta` the `ResponseMeta` component and `data` a named `*Response` component, or for a collection
 * an array of them (with an optional `page` alongside).
 */
function checkSuccessSchema(schema: unknown, at: string, finding: Report): void {
  const envelope =
    'a success body is the { data, meta } envelope (section 5): data a named *Response component or an array of them, meta the ResponseMeta component, both required';
  if (!isRecord(schema) || !isRecord(schema.properties)) {
    finding('OAS_DTO_NAME', at, envelope);
    return;
  }
  const { data, meta } = schema.properties;
  const required = Array.isArray(schema.required) ? (schema.required as unknown[]) : [];
  if (!required.includes('data') || !required.includes('meta'))
    finding('OAS_SHAPE', `${at}/required`, envelope);
  if (wrongKind(meta, 'schemas', `${at}/properties/meta`, finding)) return;
  if (refName(meta) !== 'ResponseMeta')
    finding('OAS_SHAPE', `${at}/properties/meta`, 'meta is the ResponseMeta component');
  const dataAt = `${at}/properties/data`;
  const target = isRecord(data) && data.type === 'array' ? data.items : data;
  const targetAt = isRecord(data) && data.type === 'array' ? `${dataAt}/items` : dataAt;
  if (wrongKind(target, 'schemas', targetAt, finding)) return;
  const name = refName(target);
  if (name === undefined) {
    finding(
      'OAS_DTO_NAME',
      targetAt,
      'data is a $ref to a named *Response component, or an array of them',
    );
  } else if (!name.endsWith('Response')) {
    finding('OAS_DTO_NAME', targetAt, `response schema "${name}" must end with Response`);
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
