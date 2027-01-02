/**
 * FIX-REPO-004 validator tests: the thirteen domain package skeletons and their manifests. One
 * positive run against the repository, one against the fixture, a transcription check of every
 * committed manifest against its domain specification, and one deliberate violation per rule
 * (AC-03).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import {
  APPROVED_DOMAINS,
  DOMAIN_ALLOWED_DEPENDENCIES,
  DOMAIN_FORBIDDEN_DEPENDENCIES,
  DOMAIN_LAYERS,
  DOMAIN_PACKAGE_PREFIX,
  DOMAIN_POLICY_DIRECTORY,
  DOMAIN_TSCONFIG_PRESETS,
  EVENT_REGISTRY_PATH,
  PORT_COMMAND_ALLOWLIST,
  validateWorkspace,
} from './validate-workspace.mjs';
import { parseYamlSubset } from './manifest-yaml.mjs';
import {
  DOMAIN_PATHS,
  domainManifest,
  domainPackage,
  editJson,
  fixtureEvent,
  makeFixture,
  toYaml,
  write,
} from './test-support/workspace-fixture.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const validatorPath = join(here, 'validate-workspace.mjs');

const codes = (result) => result.findings.map((finding) => finding.code);
const findingsFor = (result, code) => result.findings.filter((finding) => finding.code === code);
const messagesFor = (result, code) => findingsFor(result, code).map((finding) => finding.message);

const identity = APPROVED_DOMAINS[0];
const commerce = APPROVED_DOMAINS.find((domain) => domain.dir === 'commerce');
const manifestPath = 'domains/commerce/manifest.yaml';
const withManifest = (overrides) => (root) =>
  write(root, manifestPath, toYaml(domainManifest(commerce, overrides)));

/**
 * The whole specification. A long one may keep older amendments in a second file beside it
 * (`07-commerce-amendments-1.md`): the first file then holds the heading and a link, and the
 * amendment is read here at the place of its link, so the order of the amendments stays.
 */
function wholeSpecification(path) {
  const text = readFileSync(join(repoRoot, path), 'utf8');
  const moved =
    /^# (Amendment .+)\n\nIn force, text unchanged, in \[[^\]]+\]\(([\w-]+\.md)#\S+\)\.\n/gm;
  return text.replace(moved, (_stub, heading, file) => {
    const parts = readFileSync(join(repoRoot, dirname(path), file), 'utf8').split(/^(?=# )/m);
    const found = parts.filter((part) => part.startsWith(`# ${heading}\n`));
    assert.equal(found.length, 1, `${file} holds "${heading}" once`);
    return found[0];
  });
}

/** First-column code cells of the Markdown table in the numbered section of a domain spec. */
function specTable(text, number) {
  const start = text.search(new RegExp(`^# ${number}\\. `, 'm'));
  assert.ok(start >= 0, `section ${number} exists`);
  const rest = text.slice(start + 1);
  const end = rest.search(/^# \d+\. /m);
  const section = end < 0 ? rest : rest.slice(0, end);
  return [...section.matchAll(/^\| `([^`]+)`/gm)].map((match) => match[1]);
}

/**
 * The names a dated amendment adds to a numbered section (FIX-ID-002 decision D17): in every
 * `# Amendment YYYY-MM-DD: ...` section of the specification, each bullet that opens with
 * `**Section <number>, ...**` contributes the first code span that follows. The specification text
 * stays the source; an amendment reads together with the section it amends.
 */
function amendedNames(text, number) {
  const names = [];
  for (const amendment of text.split(/^(?=# )/m)) {
    if (!/^# Amendment \d{4}-\d{2}-\d{2}: /.test(amendment)) continue;
    const bullet = new RegExp(`^- \\*\\*Section ${number}, [^*]+\\*\\*[^\`\\n]*\`([^\`]+)\``, 'gm');
    for (const match of amendment.matchAll(bullet)) names.push(match[1]);
  }
  return names;
}

describe('FIX-REPO-004 domain package skeletons and manifests', () => {
  const fixtures = [];
  const fixture = (mutate) => {
    const root = makeFixture(mutate);
    fixtures.push(root);
    return root;
  };
  after(() => {
    for (const root of fixtures) rmSync(root, { recursive: true, force: true });
  });

  test('the approved domains are exactly the thirteen of the Architecture Constitution', () => {
    assert.deepEqual(
      APPROVED_DOMAINS.map((domain) => domain.title),
      [
        'Customer & Identity',
        'Home Intelligence',
        'Diagnosis & AI',
        'Marketplace Supply',
        'Marketplace Fulfillment',
        'Service Execution',
        'Commerce',
        'Trust & Risk',
        'Engagement',
        'Growth & Demand Orchestration',
        'Operations',
        'Intelligence Platform',
        'Ecosystem Platform',
      ],
    );
    assert.deepEqual(
      APPROVED_DOMAINS.map((domain) => domain.schema),
      [
        'identity',
        'home',
        'diagnosis',
        'supply',
        'fulfillment',
        'service',
        'commerce',
        'risk',
        'engagement',
        'growth',
        'operations',
        'intelligence',
        'ecosystem',
      ],
    );
    assert.ok(Object.isFrozen(APPROVED_DOMAINS));
    for (const domain of APPROVED_DOMAINS) {
      assert.equal(domain.name, `${DOMAIN_PACKAGE_PREFIX}${domain.dir}`);
      assert.ok(existsSync(join(repoRoot, domain.spec)), `${domain.spec} exists`);
    }
  });

  test('the repository passes and lists the thirteen domain packages', () => {
    const result = validateWorkspace(repoRoot);
    assert.deepEqual(result.findings, []);
    for (const path of DOMAIN_PATHS) assert.ok(result.packages.includes(path), path);
  });

  test('every committed manifest transcribes its domain specification', () => {
    for (const domain of APPROVED_DOMAINS) {
      const spec = wholeSpecification(domain.spec);
      const manifest = parseYamlSubset(
        readFileSync(join(repoRoot, 'domains', domain.dir, 'manifest.yaml'), 'utf8'),
      );
      assert.deepEqual(manifest.owns.entities, specTable(spec, 3), `${domain.dir} entities`);
      assert.deepEqual(
        manifest.operations.commands,
        [...specTable(spec, 7), ...amendedNames(spec, 7)],
        `${domain.dir} commands`,
      );
      assert.deepEqual(
        manifest.operations.queries,
        [...specTable(spec, 8), ...amendedNames(spec, 8)],
        `${domain.dir} queries`,
      );
      assert.deepEqual(
        manifest.publishes,
        [...specTable(spec, 9), ...amendedNames(spec, 9)],
        `${domain.dir} publishes`,
      );
      assert.ok(spec.includes(manifest.purpose), `${domain.dir} purpose is verbatim`);
      for (const statement of manifest.sync_dependencies)
        assert.ok(spec.includes(`- ${statement}`), `${domain.dir} sync dependency is verbatim`);
      assert.ok(spec.includes(`domain=${manifest.observability.domain}`), `${domain.dir} label`);
    }
  });

  test('a fully valid fixture passes', () => {
    const result = validateWorkspace(fixture());
    assert.deepEqual(result.findings, []);
    for (const path of DOMAIN_PATHS) assert.ok(result.packages.includes(path), path);
  });

  test('a directory under domains/ outside the thirteen is rejected', () => {
    const result = validateWorkspace(
      fixture((root) => {
        write(
          root,
          'domains/payments/package.json',
          JSON.stringify(domainPackage({ ...commerce, name: '@fixora/domain-payments' })),
        );
        write(
          root,
          'domains/payments/tsconfig.json',
          '{ "extends": "@fixora/tsconfig/library.json" }',
        );
      }),
    );
    assert.deepEqual(codes(result), ['REPO_DOMAIN_UNAPPROVED']);
    assert.match(result.findings[0].message, /requires an ADR/);
  });

  test('a missing approved domain is rejected', () => {
    const result = validateWorkspace(
      fixture((root) => rmSync(join(root, 'domains/commerce'), { recursive: true })),
    );
    assert.deepEqual(codes(result), ['REPO_DOMAIN_MISSING']);
    assert.equal(result.findings[0].path, 'domains/commerce/package.json');
  });

  test('a domain package with the wrong name is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        editJson(root, 'domains/commerce/package.json', (json) => {
          json.name = '@fixora/commerce';
        }),
      ),
    );
    assert.deepEqual(codes(result), ['REPO_DOMAIN_NAME']);
  });

  test('the amendment reader takes the first code span of each dated section bullet, and nothing else', () => {
    const spec = [
      '# 7. Command Contract',
      '| `DoThing` | x |',
      '# 8. Query Contract',
      '# Amendment 2026-11-02: `UndoThing`',
      '- **Section 5, State machine.** `NotACommand` changes.',
      '- **Section 7, Command contract.** `UndoThing` (Mutation) reverses it; see `DoThing`.',
      '# Amendment 2026-11-03: `Other`',
      '- **Section 7, Command contract.** `RedoThing` (Mutation).',
      '# Notes',
      '- **Section 7, Command contract.** `NotAnAmendment` (Mutation).',
    ].join('\n');
    assert.deepEqual(specTable(spec, 7), ['DoThing']);
    assert.deepEqual(amendedNames(spec, 7), ['UndoThing', 'RedoThing']);
    assert.deepEqual(amendedNames(spec, 8), []);
    const identitySpec = readFileSync(join(repoRoot, identity.spec), 'utf8');
    assert.deepEqual(amendedNames(identitySpec, 7), [
      'ReinstateUser',
      'InviteToOrganization',
      'AcceptOrganizationInvitation',
      'RevokeOrganizationInvitation',
      'RemoveOrganizationMember',
      'ChangeOrganizationMemberRoles',
      'RequestAccountDeletion',
      'CancelAccountDeletion',
      'RequestDataExport',
      'IssueExportDownloadLink',
      'SetContactAddress',
      'VerifyContactAddress',
      'ProposeRoleChange',
      'ApproveRoleChange',
      'DeclineRoleChange',
      'RecordMarketingOptOut',
    ]);
    assert.deepEqual(amendedNames(identitySpec, 8), [
      'ListOrganizationMembers',
      'GetConsentHistory',
      'GetAccountDeletionStatus',
      'GetPrivacyExportStatus',
      'GetContactFacts',
      'GetContactAddresses',
      'GetDeliveryAddress',
      'ListUsers',
      'GetUser',
      'FindUsersByEmail',
      'RevealUserContactDetails',
      'ListRoleAssignments',
      'ListRoleChangeRequests',
      'ListRoles',
      'GetVoiceInputConsent',
      'MayUseVoiceInput',
      'UserExists',
      'ListOrganizationAdministrators',
    ]);
    assert.deepEqual(amendedNames(identitySpec, 9), [
      'USER_REINSTATED',
      'HOUSEHOLD_OWNER_PROMOTED',
      'USER_DELETION_DUE',
      'ORGANIZATION_MEMBERSHIP_STARTED',
      'ORGANIZATION_MEMBERSHIP_ENDED',
      'ORGANIZATION_INVITATION_CREATED',
      'ORGANIZATION_INVITATION_ACCEPTED',
      'ACCOUNT_DELETION_REQUESTED',
      'ACCOUNT_DELETION_CANCELLED',
      'ACCOUNT_ERASURE_REQUESTED',
      'PRIVACY_EXPORT_REQUESTED',
      'PRIVACY_EXPORT_READY',
    ]);
  });

  test('the optional application entry is accepted when exported with its source file, and refused otherwise (FIX-ID-002 D5)', () => {
    const entry = {
      types: './dist/contracts/application.d.ts',
      default: './dist/contracts/application.js',
    };
    const withEntry = validateWorkspace(
      fixture((root) => {
        editJson(root, 'domains/commerce/package.json', (json) => {
          json.exports['./application'] = entry;
        });
        write(root, 'domains/commerce/src/contracts/application.ts', 'export {};\n');
      }),
    );
    assert.deepEqual(withEntry.findings, []);
    const noSource = validateWorkspace(
      fixture((root) =>
        editJson(root, 'domains/commerce/package.json', (json) => {
          json.exports['./application'] = entry;
        }),
      ),
    );
    assert.deepEqual(codes(noSource), ['REPO_DOMAIN_LAYOUT']);
    const moved = validateWorkspace(
      fixture((root) => {
        editJson(root, 'domains/commerce/package.json', (json) => {
          json.exports['./application'] = {
            types: './dist/application/index.d.ts',
            default: './dist/application/index.js',
          };
        });
        write(root, 'domains/commerce/src/contracts/application.ts', 'export {};\n');
      }),
    );
    assert.deepEqual(codes(moved), ['REPO_DOMAIN_EXPORTS']);
    // an unexported application source is an ordinary contracts file, not an entry
    const unexported = validateWorkspace(
      fixture((root) =>
        write(root, 'domains/commerce/src/contracts/application.ts', 'export {};\n'),
      ),
    );
    assert.deepEqual(unexported.findings, []);
  });

  test('an exports map that opens domain internals or drops a contract entry is rejected', () => {
    const leaked = validateWorkspace(
      fixture((root) =>
        editJson(root, 'domains/commerce/package.json', (json) => {
          json.exports['./repositories'] = {
            types: './dist/infrastructure/repositories/index.d.ts',
            default: './dist/infrastructure/repositories/index.js',
          };
        }),
      ),
    );
    assert.deepEqual(codes(leaked), ['REPO_DOMAIN_EXPORTS']);
    const moved = validateWorkspace(
      fixture((root) =>
        editJson(root, 'domains/commerce/package.json', (json) => {
          json.exports = { '.': { types: './dist/index.d.ts', default: './dist/index.js' } };
        }),
      ),
    );
    assert.deepEqual(codes(moved), ['REPO_DOMAIN_EXPORTS']);
  });

  test('a domain package depending on another domain package is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        editJson(root, 'domains/commerce/package.json', (json) => {
          json.dependencies = { '@fixora/domain-service-execution': 'workspace:*' };
          json.devDependencies['@fixora/domain-trust-risk'] = 'workspace:*';
        }),
      ),
    );
    const messages = messagesFor(result, 'REPO_DOMAIN_DEPENDENCY');
    assert.equal(messages.length, 2);
    assert.ok(
      messages.some((message) => message.includes('dependencies.@fixora/domain-service-execution')),
    );
    assert.ok(
      messages.some((message) => message.includes('devDependencies.@fixora/domain-trust-risk')),
    );
  });

  test('a domain extending a preset other than library or node is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        write(
          root,
          'domains/commerce/tsconfig.json',
          '{ "extends": "@fixora/tsconfig/next.json" }',
        ),
      ),
    );
    assert.deepEqual(codes(result), ['REPO_DOMAIN_TSCONFIG_PRESET']);
    const node = validateWorkspace(
      fixture((root) =>
        write(
          root,
          'domains/commerce/tsconfig.json',
          `{ "extends": "${DOMAIN_TSCONFIG_PRESETS[1]}" }`,
        ),
      ),
    );
    assert.deepEqual(node.findings, []);
  });

  test('a missing layer, a missing contract entry or a file outside the layer leaves is rejected', () => {
    const result = validateWorkspace(
      fixture((root) => {
        rmSync(join(root, 'domains/commerce/src/infrastructure'), { recursive: true });
        rmSync(join(root, 'domains/commerce/src/contracts/events.ts'));
        write(root, 'domains/commerce/src/domain/payment.ts', 'export {};\n');
        write(root, 'domains/commerce/src/application/handlers/pay.ts', 'export {};\n');
        write(root, 'domains/commerce/src/services/pay.ts', 'export {};\n');
      }),
    );
    const paths = findingsFor(result, 'REPO_DOMAIN_LAYOUT').map((finding) => finding.path);
    assert.deepEqual(paths.sort(), [
      'domains/commerce/src/application/handlers/pay.ts',
      'domains/commerce/src/contracts/events.ts',
      'domains/commerce/src/domain/payment.ts',
      'domains/commerce/src/infrastructure',
      'domains/commerce/src/services/pay.ts',
    ]);
    const clean = validateWorkspace(
      fixture((root) => {
        for (const [layer, leaves] of Object.entries(DOMAIN_LAYERS))
          write(root, `domains/commerce/src/${layer}/${leaves[0]}/index.ts`, 'export {};\n');
        write(root, 'domains/commerce/src/domain/README.md', '# domain\n');
      }),
    );
    assert.deepEqual(clean.findings, []);
  });

  test('src/policies/ (ADR-0010 PE-17, FIX-RISK-002 D17) admits flat .ts modules only and is optional', () => {
    assert.equal(DOMAIN_POLICY_DIRECTORY, 'policies');
    const clean = validateWorkspace(
      fixture((root) => {
        write(root, 'domains/commerce/src/policies/payout-limit.ts', 'export {};\n');
        write(root, 'domains/commerce/src/policies/README.md', '# policies\n');
      }),
    );
    assert.deepEqual(clean.findings, []);
    const result = validateWorkspace(
      fixture((root) => {
        write(root, 'domains/commerce/src/policies/nested/limit.ts', 'export {};\n');
        write(root, 'domains/commerce/src/policies/limit.js', 'export {};\n');
        write(root, 'domains/commerce/src/policies/Limit.ts', 'export {};\n');
        write(root, 'domains/commerce/src/policies/notes.json', '{}\n');
      }),
    );
    const paths = findingsFor(result, 'REPO_DOMAIN_LAYOUT').map((finding) => finding.path);
    assert.deepEqual(paths.sort(), [
      'domains/commerce/src/policies/Limit.ts',
      'domains/commerce/src/policies/limit.js',
      'domains/commerce/src/policies/nested/limit.ts',
      'domains/commerce/src/policies/notes.json',
    ]);
    assert.deepEqual(codes(result), Array(4).fill('REPO_DOMAIN_LAYOUT'));
    assert.match(
      messagesFor(result, 'REPO_DOMAIN_LAYOUT')[0],
      /src\/policies\/ holds flat lower-case \.ts modules only/,
    );
  });

  test('a missing manifest is rejected', () => {
    const result = validateWorkspace(fixture((root) => rmSync(join(root, manifestPath))));
    assert.deepEqual(codes(result), ['REPO_DOMAIN_MANIFEST_MISSING']);
  });

  test('an unreadable, incomplete, unknown-key, wrong-version or empty-list manifest is rejected', () => {
    const unreadable = validateWorkspace(
      fixture((root) => write(root, manifestPath, 'domain: commerce\npublishes: [A, B]\n')),
    );
    assert.deepEqual(codes(unreadable), ['REPO_DOMAIN_MANIFEST_INVALID']);
    assert.match(unreadable.findings[0].message, /line 2/);

    const incomplete = validateWorkspace(fixture(withManifest({ purpose: undefined })));
    assert.deepEqual(codes(incomplete), ['REPO_DOMAIN_MANIFEST_INVALID']);
    assert.match(incomplete.findings[0].message, /"purpose" is missing/);

    const unknown = validateWorkspace(fixture(withManifest({ take_rate: '0.2' })));
    assert.ok(
      messagesFor(unknown, 'REPO_DOMAIN_MANIFEST_INVALID').some((m) =>
        m.includes('unknown key "take_rate"'),
      ),
    );

    const version = validateWorkspace(fixture(withManifest({ version: 2 })));
    assert.ok(
      messagesFor(version, 'REPO_DOMAIN_MANIFEST_INVALID').some((m) =>
        m.includes('"version" must be 1'),
      ),
    );

    const empty = validateWorkspace(
      fixture(withManifest({ operations: { commands: [], queries: ['GetFixture'], jobs: [] } })),
    );
    assert.ok(
      messagesFor(empty, 'REPO_DOMAIN_MANIFEST_INVALID').some((m) =>
        m.includes('"operations.commands" must not be empty'),
      ),
    );
  });

  test('a manifest whose identity disagrees with the approved domain table is rejected', () => {
    const result = validateWorkspace(
      fixture(
        withManifest({
          domain: 'commerce-v2',
          owns: { schema: 'service', entities: ['Payment'] },
          observability: { domain: 'payments' },
        }),
      ),
    );
    const messages = messagesFor(result, 'REPO_DOMAIN_MANIFEST_IDENTITY');
    assert.equal(messages.length, 3);
    assert.ok(messages.some((message) => message.includes('"domain" must be "commerce"')));
    assert.ok(messages.some((message) => message.includes('"owns.schema" must be "commerce"')));
    assert.ok(
      messages.some((message) => message.includes('"observability.domain" must be "commerce"')),
    );
  });

  test('published events must match the registry for this owner and consumed events must be registered', () => {
    const unregistered = validateWorkspace(
      fixture(withManifest({ publishes: ['PAYMENT_CAPTURED'] })),
    );
    const messages = messagesFor(unregistered, 'REPO_DOMAIN_MANIFEST_EVENT');
    assert.equal(messages.length, 2);
    assert.ok(
      messages.some((message) =>
        message.includes('PAYMENT_CAPTURED, which the canonical event registry does not contain'),
      ),
    );
    assert.ok(
      messages.some((message) =>
        message.includes(`${fixtureEvent(commerce)} to commerce but "publishes" omits it`),
      ),
    );

    const foreign = validateWorkspace(
      fixture(withManifest({ publishes: [fixtureEvent(commerce), fixtureEvent(identity)] })),
    );
    assert.ok(
      messagesFor(foreign, 'REPO_DOMAIN_MANIFEST_EVENT').some((m) =>
        m.includes(`assigns to ${identity.dir}, not commerce`),
      ),
    );

    const consumes = validateWorkspace(
      fixture(
        withManifest({
          consumes: [
            'SERVICE_REQUEST_CANCELLED',
            'not_a_constant',
            fixtureEvent(identity),
            fixtureEvent(identity),
          ],
        }),
      ),
    );
    const consumed = messagesFor(consumes, 'REPO_DOMAIN_MANIFEST_EVENT');
    assert.ok(
      consumed.some((m) =>
        m.includes(
          'SERVICE_REQUEST_CANCELLED, which the canonical event registry does not contain',
        ),
      ),
    );
    assert.ok(consumed.some((m) => m.includes('"not_a_constant" is not an UPPER_SNAKE_CASE')));
    assert.ok(consumed.some((m) => m.includes(`${fixtureEvent(identity)} more than once`)));
  });

  test('a manifest that widens or narrows the dependency vocabulary is rejected', () => {
    const result = validateWorkspace(
      fixture(
        withManifest({
          allowed_dependencies: [...DOMAIN_ALLOWED_DEPENDENCIES, 'other-domain-repository'],
          forbidden_dependencies: DOMAIN_FORBIDDEN_DEPENDENCIES.filter(
            (item) => item !== 'vendor-sdk',
          ),
        }),
      ),
    );
    assert.deepEqual(codes(result), [
      'REPO_DOMAIN_MANIFEST_DEPENDENCY',
      'REPO_DOMAIN_MANIFEST_DEPENDENCY',
    ]);
  });

  test('a missing or unreadable canonical event registry fails closed', () => {
    const missing = validateWorkspace(fixture((root) => rmSync(join(root, EVENT_REGISTRY_PATH))));
    assert.deepEqual(codes(missing), ['REPO_DOMAIN_EVENT_REGISTRY']);
    const unreadable = validateWorkspace(
      fixture((root) => write(root, EVENT_REGISTRY_PATH, 'version: 1\nevents: [{constant: A}]\n')),
    );
    assert.deepEqual(codes(unreadable), ['REPO_DOMAIN_EVENT_REGISTRY']);
  });

  // FIX-SVC-006: the first second-version entry; a constant appears once per version, one owner
  test('a constant may appear once per version with one owner; a repeated version or a second owner fails closed', () => {
    const registryOf = (root) => readFileSync(join(root, EVENT_REGISTRY_PATH), 'utf8');
    /** The registry's first entry again, at another version and optionally another owner. */
    const again = (text, version, owner) => {
      const first = /- constant: [^\n]+\n(?: {2}[^\n]+\n)+/.exec(text)?.[0] ?? '';
      let copy = first.replace(/version: \d+/, `version: ${String(version)}`);
      if (owner !== undefined) copy = copy.replace(/owner: [^\n]+/, `owner: ${owner}`);
      return text + copy;
    };
    const twice = validateWorkspace(
      fixture((root) => write(root, EVENT_REGISTRY_PATH, again(again(registryOf(root), 2), 2))),
    );
    assert.deepEqual(codes(twice), ['REPO_DOMAIN_EVENT_REGISTRY']);
    const secondVersion = validateWorkspace(
      fixture((root) => write(root, EVENT_REGISTRY_PATH, again(registryOf(root), 2))),
    );
    assert.deepEqual(codes(secondVersion), []);
    const otherOwner = validateWorkspace(
      fixture((root) => write(root, EVENT_REGISTRY_PATH, again(registryOf(root), 3, 'commerce'))),
    );
    assert.deepEqual(codes(otherOwner), ['REPO_DOMAIN_EVENT_REGISTRY']);
  });

  test('the command line exits 1 and names the code for a domain violation', () => {
    const root = fixture((base) =>
      editJson(base, 'domains/commerce/package.json', (json) => {
        json.dependencies = { '@fixora/domain-trust-risk': 'workspace:*' };
      }),
    );
    const run = spawnSync(process.execPath, [validatorPath, '--root', root], { encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /REPO_DOMAIN_DEPENDENCY/);
    const json = spawnSync(process.execPath, [validatorPath, '--root', root, '--json'], {
      encoding: 'utf8',
    });
    assert.equal(json.status, 1);
    assert.deepEqual(codes(JSON.parse(json.stdout)), ['REPO_DOMAIN_DEPENDENCY']);
  });

  // ADR-0011 Verification, "Declared ports" (FIX-HOME-006 D9; AC-16, AC-17) -----------------------

  const trustRisk = APPROVED_DOMAINS.find((domain) => domain.dir === 'trust-risk');
  /** Commerce's manifest with the given `ports` block appended as YAML text. */
  const withPorts =
    (block, providers = {}) =>
    (root) => {
      write(root, manifestPath, `${toYaml(domainManifest(commerce))}${block}`);
      for (const [dir, operations] of Object.entries(providers)) {
        const domain = APPROVED_DOMAINS.find((candidate) => candidate.dir === dir);
        write(root, `domains/${dir}/manifest.yaml`, toYaml(domainManifest(domain, { operations })));
      }
    };
  const port = (provider, operation, kind, name = 'FixturePort') =>
    `ports:\n  - port: ${name}\n    provider: ${provider}\n    operation: ${operation}\n    kind: ${kind}\n`;

  test('the kind: command allowlist cites ADR-0011: EvaluatePolicy for any domain, the manual-action commands for Operations only, the forwarded opt-out for Engagement only', () => {
    assert.deepEqual(
      PORT_COMMAND_ALLOWLIST.map((entry) => [
        entry.consumer ?? '*',
        entry.provider,
        entry.operation,
        entry.adr,
      ]),
      [
        ['*', 'trust-risk', 'EvaluatePolicy', 'ADR-0011 S3'],
        [
          'operations',
          'marketplace-fulfillment',
          'TakeOverServiceRequest',
          'ADR-0011 S3 manual-action amendment',
        ],
        [
          'operations',
          'service-execution',
          'ConfirmRejectionPath',
          'ADR-0011 S3 manual-action amendment',
        ],
        [
          'operations',
          'service-execution',
          'CloseWorkOrderAfterAssignmentEnded',
          'ADR-0011 S3 manual-action amendment',
        ],
        [
          'engagement',
          'customer-identity',
          'RecordMarketingOptOut',
          'ADR-0011 S3 forwarded opt-out amendment',
        ],
      ],
    );
    assert.ok(Object.isFrozen(PORT_COMMAND_ALLOWLIST));
    assert.ok(PORT_COMMAND_ALLOWLIST.every((entry) => Object.isFrozen(entry)));
  });

  test('the committed Home Intelligence manifest declares its consent port, and it is accepted', () => {
    const home = parseYamlSubset(
      readFileSync(join(repoRoot, 'domains/home-intelligence/manifest.yaml'), 'utf8'),
    );
    assert.deepEqual(home.ports, [
      {
        port: 'WaitlistConsent',
        provider: 'customer-identity',
        operation: 'GetEffectiveConsent',
        kind: 'query',
      },
    ]);
    const identityManifest = parseYamlSubset(
      readFileSync(join(repoRoot, 'domains/customer-identity/manifest.yaml'), 'utf8'),
    );
    assert.ok(identityManifest.operations.queries.includes('GetEffectiveConsent'));
    assert.deepEqual(findingsFor(validateWorkspace(repoRoot), 'REPO_DOMAIN_MANIFEST_PORT'), []);
  });

  test('a query port to a provider query, and the allowlisted command, are accepted', () => {
    const query = validateWorkspace(fixture(withPorts(port(identity.dir, 'GetFixture', 'query'))));
    assert.deepEqual(query.findings, []);
    const command = validateWorkspace(
      fixture(
        withPorts(port(trustRisk.dir, 'EvaluatePolicy', 'command'), {
          [trustRisk.dir]: { commands: ['EvaluatePolicy'], queries: ['GetFixture'], jobs: [] },
        }),
      ),
    );
    assert.deepEqual(command.findings, []);
  });

  test('a port naming an unknown provider, its own domain, or an operation the provider lacks is refused', () => {
    for (const [block, message] of [
      [port('payments', 'GetFixture', 'query'), /must be an approved domain/],
      [port('commerce', 'GetFixture', 'query'), /names the declaring domain/],
      [port(identity.dir, 'GetNothing', 'query'), /must be one of customer-identity's queries/],
      // the operation exists, but as a command: the kind must match
      [port(identity.dir, 'DoFixture', 'query'), /must be one of customer-identity's queries/],
      [port(identity.dir, 'GetFixture', 'event'), /kind must be one of query, command/],
    ]) {
      const result = validateWorkspace(fixture(withPorts(block)));
      assert.deepEqual(codes(result), ['REPO_DOMAIN_MANIFEST_PORT'], block);
      assert.match(result.findings[0].message, message);
    }
  });

  test('a kind: command port off the allowlist is refused', () => {
    const result = validateWorkspace(
      fixture(withPorts(port(identity.dir, 'DoFixture', 'command'))),
    );
    assert.deepEqual(codes(result), ['REPO_DOMAIN_MANIFEST_PORT']);
    assert.match(result.findings[0].message, /not on the ADR-0011 S3 allowlist/);
  });

  test('a manual-action command port declared by a domain other than Operations is refused (consumer-scoped)', () => {
    const result = validateWorkspace(
      fixture(
        withPorts(port('marketplace-fulfillment', 'TakeOverServiceRequest', 'command'), {
          'marketplace-fulfillment': {
            commands: ['TakeOverServiceRequest'],
            queries: ['GetFixture'],
            jobs: [],
          },
        }),
      ),
    );
    assert.deepEqual(codes(result), ['REPO_DOMAIN_MANIFEST_PORT']);
    assert.match(result.findings[0].message, /not on the ADR-0011 S3 allowlist/);
  });

  test('a malformed port entry, a duplicate name or a non-list is refused', () => {
    const extraKey = `ports:\n  - port: A\n    provider: ${identity.dir}\n    operation: GetFixture\n    kind: query\n    note: x\n`;
    const duplicate = `${port(identity.dir, 'GetFixture', 'query', 'Same')}  - port: Same\n    provider: ${identity.dir}\n    operation: GetFixture\n    kind: query\n`;
    const lowercase = port(identity.dir, 'GetFixture', 'query', 'lowercase');
    for (const block of [extraKey, duplicate, lowercase]) {
      assert.deepEqual(
        codes(validateWorkspace(fixture(withPorts(block)))),
        ['REPO_DOMAIN_MANIFEST_PORT'],
        block,
      );
    }
    assert.deepEqual(codes(validateWorkspace(fixture(withPorts('ports: none\n')))), [
      'REPO_DOMAIN_MANIFEST_INVALID',
    ]);
  });
});
