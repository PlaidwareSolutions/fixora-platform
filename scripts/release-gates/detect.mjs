/**
 * FIX-PROD-007 Part 1 - what a release gate looks like in this repository (plan D-2 to D-4).
 *
 * Pure functions over text already read: nothing here opens a file, a process or a connection. Every
 * finding names a file, a line and a rule. It carries the code line only so that `check.mjs` can
 * compare it with the register; `check.mjs` never prints it, so a value never reaches the output.
 *
 * The search is textual, over code with its comments removed. It finds a refusal written with the
 * word "production", with a list of environments, with a switch constant left empty, with a refusing
 * stand-in, with a release check or with text marked as a placeholder. It cannot find a refusal that
 * uses none of these (plan section 5, limits).
 */

/** The rules, each with the words the check prints for it. */
export const RULES = Object.freeze({
  environment: 'behaves differently by environment',
  'empty-switch': 'a constant left empty or off',
  stub: 'a stand-in that refuses or withholds',
  release: 'a release check',
  placeholder: 'text or a value marked as a placeholder',
  deferred: 'a decision marked as deferred',
  approval: 'a refusal until something is approved',
  undecided: 'a value marked as undecided',
  'answer-count': 'safety answers counted and not read',
  policy: 'a policy whose value lives in the Production database',
  'tool-list': 'a tool that does not accept Production',
  'config-null': 'a Production setting that is null',
  'config-off': 'a Production adapter or switch that is off',
  'config-missing': 'a setting Staging has and Production does not',
  'config-uncovered': 'a configuration that does not cover Production',
  unproven: 'a payment case never reached in the test mode of the provider',
});

/** Characters after which a `/` starts a regular expression, not a division. */
const REGEX_BEFORE = new Set([...'(,=:[!&|?{};+-*%~^<>']);
const REGEX_KEYWORD = /(?:^|[^\w$.])(?:return|typeof|case|in|of|void|delete|throw|new|else|do)$/;

/**
 * The text with every comment replaced by spaces, line breaks kept, so a line number and the code on
 * it stay true. Strings, templates and regular expressions are kept. A quote left open (an apostrophe
 * in JSX text) ends with its line, so it can hide at most the rest of that line's comment.
 */
export function stripComments(text) {
  let out = '';
  let index = 0;
  /** Brace depths at which an open template expression returns to its template. */
  const templates = [];
  let depth = 0;

  const templateText = () => {
    while (index < text.length) {
      const char = text[index];
      if (char === '\\') {
        out += text.slice(index, index + 2);
        index += 2;
      } else if (char === '`') {
        out += char;
        index += 1;
        return;
      } else if (char === '$' && text[index + 1] === '{') {
        out += '${';
        index += 2;
        templates.push(depth);
        depth += 1;
        return;
      } else {
        out += char;
        index += 1;
      }
    }
  };

  while (index < text.length) {
    const char = text[index];
    const next = text[index + 1];
    if (char === '/' && next === '/') {
      while (index < text.length && text[index] !== '\n') {
        out += ' ';
        index += 1;
      }
    } else if (char === '/' && next === '*') {
      const close = text.indexOf('*/', index + 2);
      const end = close === -1 ? text.length : close + 2;
      out += text.slice(index, end).replace(/[^\n]/g, ' ');
      index = end;
    } else if (char === "'" || char === '"') {
      out += char;
      index += 1;
      while (index < text.length && text[index] !== '\n') {
        const inner = text[index];
        if (inner === '\\' && text[index + 1] !== '\n') {
          out += text.slice(index, index + 2);
          index += 2;
          continue;
        }
        out += inner;
        index += 1;
        if (inner === char) break;
      }
    } else if (char === '`') {
      out += char;
      index += 1;
      templateText();
    } else if (char === '/') {
      const before = out.trimEnd();
      const last = before.at(-1);
      const regex = last === undefined || REGEX_BEFORE.has(last) || REGEX_KEYWORD.test(before);
      const literal = regex
        ? /^\/(?:\\[^\n]|\[(?:\\[^\n]|[^\]\\\n])*\]|[^/\\[\n])+\//.exec(
            text.slice(index, index + 2000),
          )
        : null;
      const taken = literal === null ? char : literal[0];
      out += taken;
      index += taken.length;
    } else {
      if (char === '{') depth += 1;
      if (char === '}') {
        depth -= 1;
        out += char;
        index += 1;
        if (templates.length > 0 && templates.at(-1) === depth) {
          templates.pop();
          templateText();
        }
        continue;
      }
      out += char;
      index += 1;
    }
  }
  return out;
}

/** One line of code as the register stores it: trimmed, inner spaces collapsed. */
export const normalize = (line) => line.trim().replace(/\s+/g, ' ');

/** A type that only names the environments (`'development' | 'staging' | 'production'`). */
const ENVIRONMENT_UNION =
  /(['"])(?:development|staging|production)\1(?:\s*\|(?!\|)\s*(['"])(?:development|staging|production)\2)+/g;

const SOURCE_RULES = Object.freeze([
  // the word in code, a name or a message; and a test for one of the other two environments
  ['environment', /production/gi],
  ['environment', /[!=]==?\s*(['"`])(?:development|staging)\1/g],
  ['environment', /(['"`])(?:development|staging)\1\s*(?:as\s+\w+\s*)?[!=]==?/g],
  ['environment', /\[\s*(['"`])(?:development|staging)\1[^\]]*\]/g],
  ['environment', /\bcase\s+(['"`])(?:development|staging)\1/g],
  // a message that says so: "refused outside PUBLIC_APP_ENV=development"
  ['environment', /\boutside\s+(?:\w+\s*=\s*)?['"`]?(?:development|staging)\b/gi],
  [
    'empty-switch',
    /\b(?:const|let)\s+[A-Z][A-Z0-9_]*\s*(?::[^=;]*(?:=>[^=;]*)?)?=\s*(?:null|undefined|false|''|""|\[\s*\]|Object\.freeze\(\s*(?:\[\s*\]|\{\s*\})(?:\s+as\s+[^)]*)?\s*\)|\{\s*\}|new\s+Set(?:<[^>]*>)?\(\s*(?:\[\s*\])?\s*\))(?:\s+as\s+\w+)?\s*;/g,
  ],
  ['stub', /\b(?:refusing|unavailable|unresolved|unconfigured)[A-Z]\w*/g],
  ['stub', /\b(?:REFUSING|UNRESOLVED)_[A-Z_]+/g],
  // a composition that falls back to a list or port nobody configured
  ['stub', /\bUNCONFIGURED(?:_[A-Z_]+)?\b/g],
  ['stub', /=\s*(['"`])(?:withheld|disabled)\1/g],
  ['release', /\bassertRelease\w*\s*\(/g],
  ['release', /\brelease\s*[!=]==?\s*(?:true|false)/g],
  [
    'placeholder',
    /not[ _-]for[ _-]release|pending counsel|interim wording|\(placeholder\)|placeholder[ _-]?(?:text|wording|purpose|governance)/gi,
  ],
  // a value named as a placeholder, whatever the value is
  ['placeholder', /\b(?:const|let)\s+(?:[A-Z][A-Z0-9_]*)?PLACEHOLDER(?![a-z])\w*/g],
  ['placeholder', /\b(?:const|let)\s+\w*[pP]laceholder(?!s)\w*\s*(?::[^=;]*)?=\s*[-\d'"`]/g],
  // the refusal itself, where it is thrown: something has no approval yet
  ['approval', /\bAppError\(\s*[A-Z][A-Z0-9_]*_(?:NOT_APPROVED|OWNER_APPROVAL_REQUIRED)\b/g],
  ['undecided', /\bunresolved\(/g],
  ['undecided', /\bAppError\(\s*[A-Z][A-Z0-9_]*_(?:UNDECIDED|UNCONFIGURED|NOT_CONFIGURED)\b/g],
  // the safety check is told how many answers there are, not what they say (G-HO-004-1)
  ['answer-count', /\bintakeAnswerCount:\s*\w+(?:\.\w+)*\.length\b/g],
  ['deferred', /\bstatus:\s*(['"`])deferred\1/g],
]);

const lineStarts = (text) => {
  const starts = [0];
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) starts.push(at + 1);
  return starts;
};

/** A declared policy: its version is approved and activated in a database, never in the repository. */
const POLICY_FILE = /^domains\/[^/]+\/src\/policies\//;
const POLICY_NAME = /\bname:\s*(['"`])[a-z][a-z-]*(?:\.[a-z-]+)+\1/g;

/** Every place in one source file that a rule matches: one finding per line, with its rules. */
export function detectSource(file, text) {
  const rules = POLICY_FILE.test(file) ? [...SOURCE_RULES, ['policy', POLICY_NAME]] : SOURCE_RULES;
  return detectWith((code) => [...rules, ...namedEnvironmentRule(code)], file, text);
}

/** The assignment of a constant or a small function whose value is a test for an environment. */
const ENVIRONMENT_NAME =
  /\b(?:const|let)\s+(\w+)\s*(?::[^=;{]*)?=([^;{]*?)(?:[!=]==?\s*(['"`])(?:development|staging|production)\3|(['"`])(?:development|staging|production)\4\s*[!=]==?)/g;
const ENVIRONMENT_FUNCTION =
  /\bfunction\s+(\w+)\s*\([^)]*\)[^{]*\{\s*return\s+[^;{]*?[!=]==?\s*(['"`])(?:development|staging|production)\2/g;

/**
 * A rule for the lines that decide something by a name that holds an environment test, so a refusal
 * does not disappear behind `const development = env === 'development'`. A test that is only an
 * argument of a call (`createReporter(env === ... )`) names nothing. Names are followed inside one
 * file; a test another file exports is a limit (plan section 5).
 */
function namedEnvironmentRule(code) {
  const names = new Set([
    ...[...code.matchAll(ENVIRONMENT_NAME)]
      .filter(([, , before]) => !/\w\s*\([^)]*$/.test(before))
      .map(([, name]) => name),
    ...[...code.matchAll(ENVIRONMENT_FUNCTION)].map(([, name]) => name),
  ]);
  if (names.size === 0) return [];
  const any = [...names].join('|');
  return [
    [
      'environment',
      new RegExp(
        `!\\s*\\(?\\s*(?:${any})\\b(?!\\.)|(?<![.\\w])(?:${any})(?:\\([^()]*\\))?\\s*(?:&&|\\|\\||\\?(?!\\.))|(?:&&|\\|\\||\\bif\\s*\\()\\s*(?:${any})\\b(?!\\.)`,
        'g',
      ),
    ],
  ];
}

/** A list of environments in a repository tool that leaves Production out, or refuses it by name. */
const TOOL_LIST = /\[\s*(?:(['"`])(?:development|staging|production)\1\s*,?\s*)+\]/g;

export function detectToolLists(file, text) {
  return detectWith([['tool-list', TOOL_LIST]], file, text).filter(
    ({ text: line }) =>
      !(/['"`]development['"`]/.test(line) && /['"`]production['"`]/.test(line)) &&
      /\bconst\s+[A-Z]/.test(line),
  );
}

/** Words of a refusal, and the empty answers a refusing branch returns. */
const REFUSAL =
  /\bthrow\b|\brefus|\bnot (?:accepted|allowed|permitted|available)\b|\breturn\s+(?:null|undefined|false|\[\s*\]|(['"`])(?:unavailable|withheld|disabled|none)\1)/i;
const ALL_ENVIRONMENTS = /development\b[\s\S]*\bstaging\b[\s\S]*\bproduction\b/;

/** The end of the bracket that opens at `at`; the text's end when it never closes. */
function closing(code, at, open, close) {
  let depth = 0;
  for (let index = at; index < code.length; index += 1) {
    if (code[index] === open) depth += 1;
    else if (code[index] === close) {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return code.length;
}

/**
 * Whether the statement that begins on a line refuses: its own words, and the whole branch when it is
 * an `if`. A message about a value that is none of the three environments refuses no environment.
 */
function refuses(code, start, line) {
  let statement = line;
  const condition = /\bif\s*\(/.exec(line);
  if (condition !== null) {
    const after = closing(code, start + condition.index + condition[0].length - 1, '(', ')');
    const block = /^\s*\{/.exec(code.slice(after, after + 200));
    const semicolon = code.indexOf(';', after);
    const end =
      block !== null
        ? closing(code, after + block[0].length - 1, '{', '}')
        : semicolon === -1
          ? code.length
          : semicolon;
    statement = code.slice(start, Math.max(end, start + line.length));
  }
  return REFUSAL.test(statement) && !ALL_ENVIRONMENTS.test(line);
}

function detectWith(rulesFor, file, text) {
  const code = stripComments(text).replace(ENVIRONMENT_UNION, (union) =>
    union.replace(/[^\n]/g, ' '),
  );
  const rules = typeof rulesFor === 'function' ? rulesFor(code) : rulesFor;
  const starts = lineStarts(code);
  const lines = code.split('\n');
  const found = new Map();
  for (const [rule, pattern] of rules) {
    for (const match of code.matchAll(pattern)) {
      let low = 0;
      let high = starts.length - 1;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (starts[middle] <= match.index) low = middle;
        else high = middle - 1;
      }
      const entry = found.get(low) ?? { file, line: low + 1, rules: new Set() };
      entry.rules.add(rule);
      found.set(low, entry);
    }
  }
  return [...found.entries()]
    .sort(([a], [b]) => a - b)
    .map(([at, entry]) => ({
      file: entry.file,
      line: entry.line,
      rules: [...entry.rules],
      refuses: refuses(code, starts[at] ?? 0, lines[at] ?? ''),
      text: normalize(lines[at] ?? ''),
    }));
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Every leaf of a JSON value as `[path, value]`; a list item with a name is addressed by it. */
export function leaves(value, path = '') {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => {
      const key = isObject(item) ? (item.name ?? item.role ?? item.id ?? index) : index;
      return leaves(item, `${path}[${String(key)}]`);
    });
  }
  if (isObject(value)) {
    return Object.entries(value).flatMap(([key, item]) =>
      leaves(item, path === '' ? key : `${path}.${key}`),
    );
  }
  return [[path, value]];
}

const OFF_VALUES = new Set(['none', 'unselected', 'off', 'false', '']);

/** The unset and switched-off settings of one Production configuration file. */
export function detectConfig(file, config) {
  const found = [];
  for (const [path, value] of leaves(config)) {
    if (value === null) found.push({ file, path, rules: ['config-null'] });
    else if (/\.variables\./.test(path) && OFF_VALUES.has(String(value).trim().toLowerCase())) {
      found.push({ file, path, rules: ['config-off'] });
    }
  }
  return found;
}

const serviceSettings = (service) => [
  ...Object.keys(service?.variables ?? {}).map((name) => `variables.${name}`),
  ...(service?.sealedVariables ?? []).map((name) => `sealedVariables.${name}`),
  ...((service?.customDomains ?? []).length > 0 ? ['customDomains'] : []),
];

/** What a service has on Staging and not in Production, by name only: never a value. */
export function detectMissing(file, production, staging) {
  const byName = new Map((production?.services ?? []).map((service) => [service.name, service]));
  return (staging?.services ?? []).flatMap((service) => {
    const mine = byName.get(service.name);
    if (mine === undefined) {
      return [{ file, path: `services[${service.name}]`, rules: ['config-missing'] }];
    }
    const held = new Set(serviceSettings(mine));
    return serviceSettings(service)
      .filter((setting) => !held.has(setting))
      .map((setting) => ({
        file,
        path: `services[${service.name}].${setting}`,
        rules: ['config-missing'],
      }));
  });
}

/** Every payment case still unproven, one finding each, so that one left over holds the gate open. */
export function detectUnproven(file, names) {
  return names.map((name) => ({ file, path: `cases[${name}]`, rules: ['unproven'] }));
}

/** The edge baseline: whether it covers Production, and each threshold decision still open. */
export function detectBaseline(file, baseline) {
  const covered = (baseline?.environments ?? []).includes('production');
  const open = new Set(
    leaves(baseline)
      .filter(([path]) => /(?:^|\.)unresolved$/.test(path))
      .map(([, decision]) => String(decision)),
  );
  return [
    ...(covered ? [] : [{ file, path: 'environments', rules: ['config-uncovered'] }]),
    ...[...open].sort().map((decision) => ({
      file,
      path: `unresolved.${decision}`,
      rules: ['undecided'],
    })),
  ];
}
