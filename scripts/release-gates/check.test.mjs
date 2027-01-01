/**
 * FIX-PROD-007 Part 1 - tests of the release gate check. Every test builds its own small tree: none
 * reads the real one, so a gate added elsewhere never fails somebody else's pull request (plan D-9).
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { CHECKLIST_PATH, CONFIG_PATHS, REGISTER_PATH, main, registerProblems } from './check.mjs';
import { detectBaseline, detectSource, detectToolLists } from './detect.mjs';

const GATE_FILE = 'apps/api/src/gate.ts';
const GATE_LINE = "if (appEnv === 'production') throw new Error('REFUSAL_WORDS');";
const SEAM_FILE = 'apps/ai-worker/src/bootstrap.ts';
const SEAM_LINE = "if (context.environment === 'production') {";

const register = () => ({
  entries: [
    {
      id: 'PM-01',
      class: 'permanent',
      title: 'the test seam',
      why: 'closed for good',
      code: [{ file: SEAM_FILE, text: SEAM_LINE }],
    },
    {
      id: 'RG-01',
      class: 'gate',
      title: 'the code gate',
      why: 'a record',
      who: 'Owner',
      stage: 'paid pilot',
      code: [{ file: GATE_FILE, text: GATE_LINE }],
    },
    {
      id: 'RG-02',
      class: 'gate',
      title: 'the settings gate',
      why: 'a record',
      who: 'Owner',
      stage: 'paid pilot',
      settings: [
        { file: CONFIG_PATHS.railway, path: 'services[*].region' },
        { file: CONFIG_PATHS.railway, path: 'services[*].variables.PAYMENT_PROVIDER' },
      ],
    },
  ],
});
const railway = (extra = {}) => ({
  project: { id: 'project-value' },
  services: [
    {
      name: 'fixora-api',
      region: null,
      variables: { PAYMENT_PROVIDER: 'none', ...extra },
      sealedVariables: [],
    },
  ],
});
const PM_ROW = '| PM-01 | seam | Permanent |\n';
const checklist = (first = 'blocking', second = 'blocking') =>
  `| ID | What | State |\n| --- | --- | --- |\n| RG-01 | code | ${first} |\n| RG-02 | set | ${second} |\n${PM_ROW}`;

const REAL = (path) => join(import.meta.dirname, '../..', path);
let root;
const put = (path, content) => {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
};
const run = (...flags) => {
  const out = [];
  const code = main([...flags, '--root', root], {
    stdout: (text) => out.push(text),
    stderr: (text) => out.push(text),
  });
  return { code, text: out.join('\n') };
};
const runJson = () => {
  const { code, text } = run('--json');
  return { code, ...JSON.parse(text) };
};
const ids = (items) => items.map(({ id }) => id);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'release-gates-'));
  put(GATE_FILE, `export const a = 1;\n${GATE_LINE}\n`);
  put(SEAM_FILE, `${SEAM_LINE}\n}\n`);
  for (const directory of ['domains', 'platform', 'packages', 'scripts']) {
    put(`${directory}/x/src/index.ts`, 'export const value = 1;\n');
  }
  put(CONFIG_PATHS.railway, railway());
  put(CONFIG_PATHS.staging, { services: [{ name: 'fixora-api', variables: {} }] });
  put(CONFIG_PATHS.cloudflare, { zone: { id: 'zone-value' } });
  put(CONFIG_PATHS.r2, { account: { id: 'account-value' } });
  put(CONFIG_PATHS.baseline, { environments: ['staging', 'production'] });
  put(`${CONFIG_PATHS.promotions}/approval.json`, {});
  put(CONFIG_PATHS.unproven, { cases: [] });
  put(REGISTER_PATH, register());
  put(CHECKLIST_PATH, checklist());
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('the unfinished wording of the homeowner app, in this repository', () => {
  const report = () => {
    const out = [];
    const code = main(['--json'], { stdout: (text) => out.push(text), stderr: () => undefined });
    return { code, ...JSON.parse(out.join('\n')) };
  };
  const WORDING = ['RG-17', 'RG-18', 'RG-19', 'RG-20', 'RG-23'];

  it('still blocks release under the quiet "(Placeholder)" mark, every mark registered', () => {
    const { code, open, unregistered, stale } = report();
    assert.equal(code, 1);
    for (const id of WORDING) {
      const gate = open.find((entry) => entry.id === id);
      assert.ok(gate, id);
      assert.ok(
        gate.found.some(({ file }) => /^apps\/homeowner\/src\/(?:app|components)\//.test(file)),
        `${id} is found where a person reads the wording`,
      );
    }
    const ours = ({ file }) => file?.startsWith('apps/homeowner/');
    const wording = unregistered.filter((x) => ours(x) && x.rules.includes('placeholder'));
    assert.deepEqual([wording, stale.filter(ours)], [[], []]);
  });
});

describe('the unproven payment cases (FIX-COM-006 box 4)', () => {
  const unproven = (...names) => ({ cases: names.map((name) => ({ case: name, gap: 'G-X-1' })) });
  const onlyTheList = () => {
    const entries = register();
    entries.entries[2].settings.push({ file: CONFIG_PATHS.unproven, path: 'cases[*]' });
    put(REGISTER_PATH, entries);
    const set = railway({ PAYMENT_PROVIDER: 'real' });
    set.services[0].region = 'somewhere';
    put(CONFIG_PATHS.railway, set);
  };

  it('hold their gate open by themselves, down to the last one', () => {
    onlyTheList();
    put(CONFIG_PATHS.unproven, unproven('capture: DECLINED'));
    const { code, open } = runJson();
    assert.equal(code, 1);
    assert.deepEqual(open.find(({ id }) => id === 'RG-02').found, [
      { file: CONFIG_PATHS.unproven, path: 'cases[capture: DECLINED]', rules: ['unproven'] },
    ]);
    put(CONFIG_PATHS.unproven, unproven());
    assert.deepEqual(ids(runJson().open), ['RG-01']);
  });

  it('block when no gate of the register names them', () => {
    put(CONFIG_PATHS.unproven, unproven('capture: DECLINED'));
    assert.deepEqual(
      runJson().unregistered.map(({ path }) => path),
      ['cases[capture: DECLINED]'],
    );
  });

  it('stop the check when the list is missing or not sound: never "none left"', () => {
    const twice = unproven('capture: DECLINED', 'capture: DECLINED');
    for (const list of ['[]', '{}', { cases: {} }, { cases: ['capture'] }, twice, 'x']) {
      put(CONFIG_PATHS.unproven, list);
      assert.equal(run().code, 2, JSON.stringify(list));
    }
    rmSync(join(root, CONFIG_PATHS.unproven));
    assert.equal(run().code, 2);
  });

  it('hold RG-21 open in this repository, every listed case, whatever else is lifted', () => {
    const { entries } = JSON.parse(readFileSync(REAL(REGISTER_PATH), 'utf8'));
    const site = entries
      .find(({ id }) => id === 'RG-21')
      .settings.find(({ file }) => file === CONFIG_PATHS.unproven);
    assert.deepEqual(site, { file: CONFIG_PATHS.unproven, path: 'cases[*]' });
    const out = [];
    main(['--json'], { stdout: (text) => out.push(text), stderr: () => undefined });
    const gate = JSON.parse(out.join('\n')).open.find(({ id }) => id === 'RG-21');
    const { cases } = JSON.parse(readFileSync(REAL(CONFIG_PATHS.unproven), 'utf8'));
    assert.deepEqual(
      gate.found.filter(({ file }) => file === CONFIG_PATHS.unproven).map(({ path }) => path),
      cases.map((one) => `cases[${one.case}]`),
    );
  });
});

describe("the server's draft wording of a diagnosis, in this repository", () => {
  it('still blocks release: every draft set and the mark itself are found', () => {
    const out = [];
    const code = main(['--json'], { stdout: (text) => out.push(text), stderr: () => undefined });
    const { open, stale } = JSON.parse(out.join('\n'));
    assert.equal(code, 1);
    const found = open.find(({ id }) => id === 'RG-11').found.map(({ file }) => file);
    const set = 'domains/diagnosis-ai/src/domain/value-objects/';
    for (const name of [
      'intake-questions',
      'capture-requirements',
      'result-wording',
      'status-wording',
      'placeholder-mark',
    ]) {
      assert.ok(found.includes(`${set}${name}.ts`), name);
    }
    assert.deepEqual(
      stale.filter(({ file }) => file?.startsWith(set)),
      [],
    );
  });
});

describe('release gate check', () => {
  it('lists every open gate, exits 1, and keeps the permanent refusal apart', () => {
    const result = runJson();
    assert.equal(result.code, 1);
    assert.deepEqual(ids(result.open), ['RG-01', 'RG-02']);
    assert.deepEqual(
      result.notCounted.map(({ id, class: name }) => [id, name]),
      [['PM-01', 'permanent']],
    );
    assert.deepEqual([result.unregistered, result.stale, result.drift], [[], [], []]);
    assert.equal(result.open[0].found[0].line, 2);
  });

  it('exits 0 only when nothing blocks, with the permanent refusal still in the code', () => {
    put(GATE_FILE, 'export const a = 1;\n');
    const open = railway();
    open.services[0].region = 'somewhere';
    open.services[0].variables.PAYMENT_PROVIDER = 'real';
    put(CONFIG_PATHS.railway, open);
    put(CHECKLIST_PATH, PM_ROW);
    put(REGISTER_PATH, { entries: register().entries.slice(0, 1) });
    const { code, text } = run();
    assert.equal(code, 0, text);
    assert.match(text, /This is not a go/);
  });

  for (const [name, line] of [
    ['a new production refusal', "if (environment === 'production') return refuse();"],
    ['a refusal of everything but Staging', "if (appEnv !== 'staging') return refuse();"],
    ['a new empty switch', 'export const PAYOUT_LIMIT: number | null = null;'],
    ['a new switch that is off', 'export const REFUNDS_APPROVED = false as boolean;'],
    ['a new undecided value', "export const WINDOW = unresolved('OD-X-01');"],
    ['a new refusing stand-in', 'port: refusingTaxPort,'],
    ['new placeholder wording', 'const text = `Placeholder wording for the receipt`;'],
    ['a draft sentence with the quiet mark', '<p>Contact us here. (Placeholder)</p>'],
    ['a new deferred decision', "status: 'deferred',"],
    ['a value named as a placeholder', 'const NEW_LIMIT_PLACEHOLDER = 5;'],
    ['a value named as a placeholder in small letters', 'const newLimitPlaceholder = 5;'],
    ['a refusal outside one environment', "throw new Error('refused outside Development');"],
    ['a new empty table', 'export const LIMITS: Limits = Object.freeze({});'],
    ['a new refusal until somebody decides', 'throw new AppError(TAX_RATE_UNDECIDED);'],
    ['a new list nobody configured', 'taxCodes: deps.taxCodes ?? UNCONFIGURED,'],
    ['a new refusal until approval', 'throw new AppError(TAX_TEXT_NOT_APPROVED);'],
    ['a new refusal until the owner approves', 'throw new AppError(TAX_OWNER_APPROVAL_REQUIRED);'],
  ]) {
    it(`finds ${name} that nobody registered`, () => {
      put('domains/x/src/added.ts', `// a comment\n${line}\n`);
      const { code, unregistered } = runJson();
      assert.equal(code, 1);
      assert.deepEqual(
        unregistered.map(({ file, line: at }) => [file, at]),
        [['domains/x/src/added.ts', 2]],
      );
    });
  }

  it('finds a second copy of a registered line', () => {
    put(GATE_FILE, `${GATE_LINE}\n${GATE_LINE}\n`);
    assert.equal(runJson().unregistered.length, 2);
  });

  describe('the record types whose keeping period is undecided', () => {
    const FILE = 'platform/retention/src/registry.ts';
    const LINE = "status: 'deferred',";
    /** As the real file writes them: two literals, and one made by a helper. */
    const registry = (states, last = '') =>
      [
        "const kept = (id: string) => ({ id, status: 'deferred' as const });",
        'export const RETENTION_CLASSES = [',
        ...Object.entries(states).map(
          ([id, state]) => `  {\n    id: '${id}',\n    status: '${state}',\n  },`,
        ),
        `  kept('made-by-helper'),${last}`,
        '];',
      ].join('\n');
    const withRegistry = (list) => {
      const own = register();
      own.entries[1].code.push(
        { file: FILE, text: LINE },
        { file: FILE, text: "const kept = (id: string) => ({ id, status: 'deferred' as const });" },
      );
      if (list !== undefined) own.deferredClasses = list;
      return own;
    };
    const LIST = { entry: 'RG-01', file: FILE, ids: ['first', 'made-by-helper'] };
    const found = () => {
      const { code, unregistered, stale } = runJson();
      return { code, added: unregistered.map(({ path }) => path), gone: stale.map((s) => s.path) };
    };

    beforeEach(() => {
      put(REGISTER_PATH, withRegistry(LIST));
      put(FILE, registry({ first: 'deferred', second: 'active' }));
    });

    it('are compared by name: nothing to report while they are the registered ones', () => {
      assert.deepEqual(found(), { code: 1, added: [], gone: [] });
    });

    it('a period decided for one while another is left open is noticed, although the lines are as many as before', () => {
      put(FILE, registry({ first: 'active', second: 'deferred' }));
      assert.deepEqual(found(), { code: 1, added: ['class second'], gone: ['class first'] });
      const { text } = run();
      assert.match(text, /platform\/retention\/src\/registry\.ts class second/);
      assert.match(text, /RG-01 {2}platform\/retention\/src\/registry\.ts class first/);
    });

    it('one more, made by a helper, is noticed, although no line says so', () => {
      put(FILE, registry({ first: 'deferred', second: 'active' }, " kept('one-more'),"));
      assert.deepEqual(found(), { code: 1, added: ['class one-more'], gone: [] });
    });

    it('one that is registered and no longer there is noticed', () => {
      put(REGISTER_PATH, withRegistry({ ...LIST, ids: [...LIST.ids, 'no-longer-there'] }));
      assert.deepEqual(found(), { code: 1, added: [], gone: ['class no-longer-there'] });
    });

    it('stops the check, never "none", when the list or the file is not sound', () => {
      for (const [list, words] of [
        [{ ...LIST, entry: 'RG-99' }, /deferredClasses/],
        [{ ...LIST, entry: 'PM-01' }, /deferredClasses/],
        [{ ...LIST, file: '' }, /deferredClasses/],
        [{ ...LIST, ids: [] }, /deferredClasses/],
        [{ ...LIST, ids: ['first', 'first'] }, /deferredClasses/],
        [null, /deferredClasses/],
        [{ ...LIST, file: 'platform/retention/src/gone.ts' }, /gone\.ts cannot be read/],
      ]) {
        put(REGISTER_PATH, withRegistry(list));
        const { code, text } = run();
        assert.equal(code, 2, JSON.stringify(list));
        assert.match(text, words);
      }
    });

    for (const [name, text] of [
      ['holds no list', 'export const OTHER = [];'],
      ['holds an empty list', 'export const RETENTION_CLASSES = [];'],
      ['holds a class without a name', "export const RETENTION_CLASSES = [{ status: 'active' }];"],
    ]) {
      it(`stops when the file ${name}`, () => {
        put(FILE, text);
        const { code, text: said } = run();
        assert.equal(code, 2);
        assert.match(said, /registry\.ts cannot be read/);
      });
    }

    it('stops when the file names one record type twice, decided once and left open once', () => {
      put(FILE, registry({ first: 'deferred', 'made-by-helper': 'active' }));
      const { code, text } = run();
      assert.equal(code, 2);
      assert.match(text, /registry\.ts names a record type twice/);
    });

    it('are listed for this repository', () => {
      const own = JSON.parse(readFileSync(REAL(REGISTER_PATH), 'utf8'));
      assert.equal(own.deferredClasses?.entry, 'RG-31');
      assert.equal(own.deferredClasses.file, FILE);
    });
  });

  it('is not disturbed by a registered line that moved or was re-indented', () => {
    put(GATE_FILE, `\n\n\n    ${GATE_LINE}\n`);
    const { unregistered, stale } = runJson();
    assert.deepEqual([unregistered, stale], [[], []]);
  });

  it('finds an unset Production setting, one switched off and one only Staging has', () => {
    put(CONFIG_PATHS.railway, { ...railway({ EMAIL_PROVIDER: 'none' }), budget: null });
    put(CONFIG_PATHS.staging, {
      services: [
        {
          name: 'fixora-api',
          variables: { NEW_LIMIT: 'staging-value' },
          sealedVariables: ['NEW_KEY'],
        },
      ],
    });
    assert.deepEqual(
      runJson()
        .unregistered.map(({ path }) => path)
        .sort(),
      [
        'budget',
        'services[fixora-api].sealedVariables.NEW_KEY',
        'services[fixora-api].variables.EMAIL_PROVIDER',
        'services[fixora-api].variables.NEW_LIMIT',
      ],
    );
  });

  it('finds a missing release approval, an uncovered edge and a tool that leaves Production out', () => {
    rmSync(join(root, CONFIG_PATHS.promotions, 'approval.json'));
    put(CONFIG_PATHS.baseline, { environments: ['staging'], limit: { unresolved: 'OD-X-02' } });
    put('scripts/x/tool.mjs', "const ENVIRONMENTS = ['development', 'staging'];\n");
    assert.deepEqual(
      runJson().unregistered.map(({ file, path }) => path ?? file),
      ['scripts/x/tool.mjs', 'environments', 'unresolved.OD-X-02', 'approval'],
    );
  });

  it('reports a registered gate or protection that is gone, and blocks', () => {
    put(SEAM_FILE, 'export const a = 1;\n');
    const result = runJson();
    assert.equal(result.code, 1);
    assert.deepEqual(ids(result.stale), ['PM-01']);
  });

  it('reports a registered setting that is no longer unset', () => {
    const set = railway();
    set.services[0].region = 'somewhere';
    put(CONFIG_PATHS.railway, set);
    const { stale } = runJson();
    assert.deepEqual(
      stale.map(({ id, path }) => [id, path]),
      [['RG-02', 'services[*].region']],
    );
  });

  it('does not hold a gate open by a support line alone', () => {
    const entries = register();
    entries.entries[1].code.push({ file: GATE_FILE, text: 'const NOTE = null;', support: true });
    put(REGISTER_PATH, entries);
    put(GATE_FILE, 'const NOTE = null;\n');
    const result = runJson();
    assert.deepEqual(result.unregistered, []);
    assert.deepEqual(ids(result.open), ['RG-02']);
  });

  it('refuses a checklist that still calls a lifted gate blocking', () => {
    put(GATE_FILE, 'export const a = 1;\n');
    assert.match(runJson().drift.join(), /RG-01 is marked blocking .* no longer found/);
  });

  describe('with no gate open', () => {
    beforeEach(() => {
      put(GATE_FILE, 'export const a = 1;\n');
      const set = railway({ PAYMENT_PROVIDER: 'real' });
      set.services[0].region = 'somewhere';
      put(CONFIG_PATHS.railway, set);
      put(CHECKLIST_PATH, PM_ROW);
      put(REGISTER_PATH, { entries: register().entries.slice(0, 1) });
    });

    it('blocks on a disagreement alone', () => {
      put(CHECKLIST_PATH, `${PM_ROW}| RG-09 | made up | blocking |\n`);
      const { code, open, unregistered, stale, drift } = runJson();
      assert.deepEqual([open, unregistered, stale, drift.length], [[], [], [], 1]);
      assert.equal(code, 1);
    });

    it('blocks on a stale entry alone', () => {
      put(SEAM_FILE, 'export const a = 1;\n');
      const { code, open, unregistered, stale, drift } = runJson();
      assert.deepEqual([open, unregistered, stale.length, drift], [[], [], 1, []]);
      assert.equal(code, 1);
    });
  });

  it('finds a whole service Staging has and Production does not', () => {
    put(CONFIG_PATHS.staging, {
      services: [{ name: 'fixora-api', variables: {} }, { name: 'fixora-new' }],
    });
    assert.deepEqual(
      runJson().unregistered.map(({ path }) => path),
      ['services[fixora-new]'],
    );
  });

  it('refuses a checklist that calls an open gate met', () => {
    put(CHECKLIST_PATH, checklist('met'));
    assert.match(runJson().drift.join(), /RG-01 is marked met .* still open/);
  });

  it('refuses a checklist that misses a gate, invents one, repeats one or gives no state', () => {
    put(CHECKLIST_PATH, '| RG-01 | code | soon |\n| RG-09 | made up | blocking |\n');
    const text = runJson().drift.join('\n');
    assert.match(text, /RG-01 has no state/);
    assert.match(text, /RG-02 has no row/);
    assert.match(text, /RG-09 is in the checklist and not in the register/);
    put(CHECKLIST_PATH, checklist() + checklist());
    assert.match(runJson().drift.join('\n'), /RG-01 has 2 rows/);
  });

  it('finds a refusal behind a local variable or a small function that tests the environment', () => {
    for (const [test, use] of [
      ["const local = env === 'development';", 'if (photo && !local) stop();'],
      ["const live: boolean = env === 'production';", 'if (live) stop();'],
      ["const isLive = (env) => env === 'production';", 'if (isLive(env)) stop();'],
      [
        "function isLive(env) { return env === 'production'; }",
        'return isLive(env) ? null : open;',
      ],
    ]) {
      put('domains/x/src/added.ts', `${test}\nconst other = 1;\n${use}\n`);
      assert.deepEqual(
        runJson().unregistered.map(({ line }) => line),
        [1, 3],
        use,
      );
    }
    // an argument of a call names nothing, and a name that is only read decides nothing
    const quiet = "const log = createLog(env === 'production');\nif (log) log.write();\n";
    put('domains/x/src/added.ts', quiet);
    assert.deepEqual(
      runJson().unregistered.map(({ line }) => line),
      [1],
    );
  });

  describe('an entry that is not a gate', () => {
    const FILE = 'domains/x/src/added.ts';
    const neutral = (text) => {
      const { entries } = register();
      entries.push({
        id: 'N-01',
        class: 'neutral',
        title: 't',
        why: 'w',
        code: [{ file: FILE, text }],
      });
      put(REGISTER_PATH, { entries });
    };

    it('needs exactly one row in the checklist, and the checklist invents none', () => {
      const text = "const LOG = env === 'production';";
      put(FILE, `${text}\n`);
      neutral(text);
      assert.deepEqual(runJson().drift, ['N-01 has no row in the checklist']);
      put(CHECKLIST_PATH, `${checklist()}| N-01 | log | Neutral |\n`);
      assert.deepEqual(runJson().drift, []);
      put(CHECKLIST_PATH, `${checklist()}| N-01 | log |\n| N-01 | log |\n| PR-09 | made up |\n`);
      assert.deepEqual(runJson().drift, [
        'N-01 has 2 rows in the checklist',
        'PR-09 is in the checklist and not in the register',
      ]);
    });

    for (const [name, text, rest] of [
      ['on one line', "if (env === 'production') throw new Error('no');", ''],
      [
        'in the block after it',
        "if (env === 'production') {",
        '  const a = 1;\n  return null;\n}\n',
      ],
      ['on the next line', "if (env !== 'development')", '  return undefined;\n'],
      ['in its words', "const TEXT = 'Production does not allow this: refused.';", ''],
    ]) {
      it(`is not neutral when it refuses by environment ${name}, row or not`, () => {
        put(FILE, `${text}\n${rest}`);
        neutral(text);
        put(CHECKLIST_PATH, `${checklist()}| N-01 | log | Neutral |\n`);
        const { code, drift } = runJson();
        assert.equal(code, 1);
        assert.deepEqual(drift, [`N-01 is neutral, and ${FILE}:1 refuses by environment`]);
      });
    }

    it('may name an environment, and may be followed by a refusal of something else', () => {
      const text = "if (env === 'production') log();";
      put(FILE, `${text}\nif (value === undefined) throw new Error('no value');\n`);
      neutral(text);
      put(CHECKLIST_PATH, `${checklist()}| N-01 | log | Neutral |\n`);
      assert.deepEqual(runJson().drift, []);
    });
  });

  describe('the counts of the checklist', () => {
    const counted = (total, section) =>
      `## 1. Short\n\n${total}\n\n## 3. Gates\n\n${section}\n\n${checklist()}`;
    const TOTAL =
      'Of the 2 lines below, **0 are met, 2 are blocking and 0 were not checked**. Another 0 are rules.';
    const SECTION = '0 met, 2 blocking, 0 not checked.';

    it('agree with its rows', () => {
      put(CHECKLIST_PATH, counted(TOTAL, SECTION));
      assert.deepEqual(runJson().drift, []);
    });

    it('block when a section or the total is wrong or missing', () => {
      for (const section of [SECTION.replace('2', '1'), '']) {
        put(CHECKLIST_PATH, counted(TOTAL, section));
        assert.match(
          runJson().drift.join('\n'),
          /^the count of "3\. Gates" is wrong: .* 2 blocking/,
        );
      }
      for (const total of [
        TOTAL.replace('2 are', '1 are'),
        TOTAL.replace('2 lines', '3 lines'),
        '',
      ]) {
        put(CHECKLIST_PATH, counted(total, SECTION));
        const { code, drift } = runJson();
        assert.equal(code, 1);
        assert.match(drift.join('\n'), /^the total of section 1 is wrong: .* 2 blocking/);
      }
    });
  });

  it('keeps blocking on a gate the checklist records as waived: a waiver is not met', () => {
    put(CHECKLIST_PATH, checklist('waived in writing'));
    const result = runJson();
    assert.deepEqual(result.drift, []);
    assert.deepEqual(ids(result.open), ['RG-01', 'RG-02']);
  });

  it('prints no code line and no value', () => {
    put('domains/x/src/added.ts', "const KEY = 'hidden-value'; if (e === 'production') stop();\n");
    put(CONFIG_PATHS.staging, {
      services: [{ name: 'fixora-api', variables: { NEW: 'staging-value' } }],
    });
    for (const text of [run().text, run('--json').text]) {
      assert.match(text, /domains\/x\/src\/added\.ts/);
      assert.match(text, /variables\.NEW/);
      assert.doesNotMatch(text, /hidden-value|staging-value|project-value|REFUSAL_WORDS/);
    }
  });

  it('exits 2, never 0, when something it needs cannot be read', () => {
    for (const path of [...Object.values(CONFIG_PATHS), REGISTER_PATH, CHECKLIST_PATH, 'domains']) {
      const directory = path === 'domains' || path === CONFIG_PATHS.promotions;
      const kept = directory ? undefined : readFileSync(join(root, path), 'utf8');
      rmSync(join(root, path), { recursive: true });
      const { code, text } = run();
      assert.equal(code, 2, path);
      assert.ok(text.includes(path), text);
      if (kept === undefined) put(`${path}/index.json`, '{}');
      else put(path, kept);
      if (path === 'domains') put('domains/x/src/index.ts', 'export {};\n');
    }
  });

  it('exits 2 on broken JSON without quoting it, and on an unknown flag', () => {
    put(CONFIG_PATHS.railway, '{ "id": hidden-value }');
    const { code, text } = run();
    assert.equal(code, 2);
    assert.doesNotMatch(text, /hidden-value/);
    assert.equal(run('--fix').code, 2);
  });

  it('refuses a register that could hide a gate', () => {
    const [permanent, gate] = register().entries;
    const problems = (...entries) => registerProblems({ entries }).join('\n');
    assert.equal(registerProblems(register()).length, 0);
    assert.match(problems({ ...gate, id: 'PM-02', class: 'permanent' }), /not a permanent refusal/);
    assert.match(problems({ ...gate, class: 'neutral' }), /only a gate has an RG id/);
    assert.match(problems({ ...gate, who: '' }), /names who acts/);
    assert.match(problems(gate, { ...gate, id: 'RG-03' }), /registered twice/);
    assert.match(problems(permanent, permanent), /used twice/);
    const support = { ...gate, code: [{ ...gate.code[0], support: true }] };
    assert.match(problems(support), /could never be open/);
    put(REGISTER_PATH, { entries: [] });
    assert.equal(run().code, 2);
  });
});

describe('detection', () => {
  const lines = (text, file = 'apps/api/src/x.ts') =>
    detectSource(file, text).map(({ line }) => line);

  it('ignores comments and keeps the line numbers after them', () => {
    assert.deepEqual(
      lines("/* production\n production */\n// production\nif (e === 'production') {}"),
      [4],
    );
  });

  it('ignores an ordinary constant and a pure environment type', () => {
    assert.deepEqual(
      lines("const LIMIT = 5;\ntype E = 'development' | 'staging' | 'production';"),
      [],
    );
  });

  it('finds a declared policy only where policies are declared', () => {
    const text = "  name: 'commerce.refund',";
    assert.deepEqual(lines(text, 'domains/commerce/src/policies/refund.ts'), [1]);
    assert.deepEqual(lines(text, 'domains/commerce/src/refund.ts'), []);
  });

  it('finds a safety check that counts the answers and does not read them (RG-36)', () => {
    assert.deepEqual(lines('intakeAnswerCount: aggregate.intakeAnswers.length,'), [1]);
    assert.deepEqual(lines('intakeAnswers: aggregate.intakeAnswers,'), []);
  });

  it('accepts a tool list that includes Production', () => {
    const text = "const E = ['development', 'staging', 'production'];";
    assert.deepEqual(detectToolLists('scripts/x.mjs', text), []);
  });

  it('names each open edge decision once', () => {
    const baseline = {
      environments: ['production'],
      a: [{ unresolved: 'OD-1' }, { unresolved: 'OD-1' }],
    };
    assert.deepEqual(
      detectBaseline('f', baseline).map(({ path }) => path),
      ['unresolved.OD-1'],
    );
  });
});

describe('the support pages, in this repository', () => {
  it('still block release while their contact details are examples (RG-20)', () => {
    const out = [];
    const code = main(['--json'], { stdout: (text) => out.push(text), stderr: () => undefined });
    const { open, stale, unregistered } = JSON.parse(out.join('\n'));
    const pages = [
      'apps/homeowner/src/components/support-contact.tsx',
      'apps/contractor/src/components/support-contact.tsx',
    ];
    assert.equal(code, 1);
    assert.deepEqual(
      open.find(({ id }) => id === 'RG-20')?.found.map(({ file }) => file),
      pages,
    );
    assert.deepEqual(
      [...stale, ...unregistered].filter(({ file }) => pages.includes(file)),
      [],
    );
  });
});
