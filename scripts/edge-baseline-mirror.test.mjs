/**
 * FIX-SEC-002, decision D5: `platform/security/edge/baseline.json` names its hosts by the service
 * roles of `docs/06-build/railway-cloudflare-deployment-manifest.yaml` and mirrors their type and
 * access level; the operations role is restricted, the management role highly restricted and the
 * strictest. The baseline carries no hostname and nothing shaped like a secret: hostnames are an
 * owner decision (OD-SEC-002-04) and keys are never committed. Any drift or leak fails here, so the
 * runtime package stays uncoupled from the governance documents while `main` cannot disagree
 * with them.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { parseYamlSubset } from './manifest-yaml.mjs';
import { contentFindings } from './secret-patterns.mjs';
import { SAMPLES } from './test-support/secret-samples.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = parseYamlSubset(
  readFileSync(join(repoRoot, 'docs/06-build/railway-cloudflare-deployment-manifest.yaml'), 'utf8'),
);
const baselineText = readFileSync(join(repoRoot, 'platform/security/edge/baseline.json'), 'utf8');
const baseline = JSON.parse(baselineText);

/** Access levels in increasing order; a service without `access` in the manifest is unrestricted. */
const ACCESS = ['unrestricted', 'restricted', 'highly_restricted'];
const TIERS = ['standard', 'strict', 'strictest'];
/** The lowest tier of every surface of a role with this access level. */
const TIER_FLOOR = {
  unrestricted: 'standard',
  restricted: 'strict',
  highly_restricted: 'strictest',
};

/** Every way the baseline's roles disagree with the manifest's public services. */
function manifestDrift(document) {
  const problems = [];
  const services = new Map(
    manifest.services
      .filter((service) => service.public === true)
      .map((service) => [service.name, service]),
  );
  const seen = new Set();
  for (const role of document.roles) {
    const service = services.get(role.role);
    if (service === undefined) {
      problems.push(`${role.role} is not a public service of the Deployment Manifest`);
      continue;
    }
    seen.add(role.role);
    if (role.kind !== service.type) problems.push(`${role.role}: kind is not ${service.type}`);
    const access = service.access ?? 'unrestricted';
    if (role.access !== access) problems.push(`${role.role}: access is not ${access}`);
    for (const surface of role.surfaces) {
      if (TIERS.indexOf(surface.tier) < TIERS.indexOf(TIER_FLOOR[access])) {
        problems.push(`${role.role}/${surface.id}: tier below ${TIER_FLOOR[access]}`);
      }
    }
  }
  for (const name of services.keys()) {
    if (!seen.has(name)) problems.push(`the public service ${name} has no role`);
  }
  return problems;
}

/** A dotted DNS name, an IPv4 address, a URL or a wildcard host. */
const HOST_LIKE = [
  /(?:^|[^A-Za-z0-9-])(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}(?![A-Za-z0-9-])/,
  /\b\d{1,3}(?:\.\d{1,3}){3}\b/,
  /[A-Za-z][A-Za-z0-9+.-]*:\/\//,
  /\*\./,
];
/** Field names that would carry a host, an origin, a key or a secret. */
const FORBIDDEN_KEY =
  /^(?:hosts?|hostnames?|domains?|zones?|origins?|urls?|secrets?|tokens?|keys?|site_?keys?|passwords?|api_?keys?)$/i;

/** Every hostname-like or secret-shaped string, and every field named for one; never the value. */
function forbiddenStrings(document, text) {
  const problems = [];
  const walk = (value, where) => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, `${where}/${index}`));
    } else if (typeof value === 'object' && value !== null) {
      for (const [key, item] of Object.entries(value)) {
        if (FORBIDDEN_KEY.test(key))
          problems.push(`${where}/${key}: field named for a host or secret`);
        walk(item, `${where}/${key}`);
      }
    } else if (typeof value === 'string') {
      if (HOST_LIKE.some((pattern) => pattern.test(value)))
        problems.push(`${where}: hostname-like`);
      if (contentFindings(value).length > 0) problems.push(`${where}: secret-shaped`);
    }
  };
  walk(document, '#');
  text.split(/\r?\n/).forEach((line, index) => {
    for (const finding of contentFindings(line))
      problems.push(`line ${index + 1}: ${finding.name}`);
  });
  return problems;
}

const copy = () => structuredClone(baseline);
const role = (document, name) => document.roles.find((candidate) => candidate.role === name);

describe('the edge baseline mirrors the Deployment Manifest (FIX-SEC-002, decision D5)', () => {
  test('one role per public service, with its type and access level', () => {
    assert.deepEqual(manifestDrift(baseline), []);
  });

  test('operations is restricted, management highly restricted and the strictest', () => {
    assert.equal(role(baseline, 'operations-web').access, 'restricted');
    assert.equal(role(baseline, 'management-web').access, 'highly_restricted');
    for (const surface of role(baseline, 'management-web').surfaces) {
      assert.equal(surface.tier, 'strictest', surface.id);
    }
    const top = Math.max(...baseline.roles.map((candidate) => ACCESS.indexOf(candidate.access)));
    assert.deepEqual(
      baseline.roles
        .filter((candidate) => ACCESS.indexOf(candidate.access) === top)
        .map((r) => r.role),
      ['management-web'],
    );
  });

  test('a role or access level that drifts from the manifest fails', () => {
    const cases = [
      (document) => (role(document, 'operations-web').access = 'unrestricted'),
      (document) => (role(document, 'management-web').access = 'restricted'),
      (document) => (role(document, 'homeowner-web').access = 'restricted'),
      (document) => (role(document, 'contractor-web').kind = 'api'),
      (document) => (role(document, 'technician-web').role = 'technician-pwa'),
      (document) => (document.roles = document.roles.filter((r) => r.role !== 'homeowner-web')),
      (document) => document.roles.push({ ...role(document, 'fixora-api'), role: 'fixora-worker' }),
      (document) => (role(document, 'management-web').surfaces[0].tier = 'strict'),
    ];
    for (const mutate of cases) {
      const document = copy();
      mutate(document);
      assert.ok(manifestDrift(document).length > 0, mutate.toString());
    }
  });
});

describe('the edge baseline carries no hostname and no secret', () => {
  test('the committed file is clean', () => {
    assert.deepEqual(forbiddenStrings(baseline, baselineText), []);
  });

  test('a hostname-like or secret-shaped string, or a field named for one, fails', () => {
    const cases = [
      (document) => (document.description = ['api', 'fixora', 'example'].join('.')),
      (document) => (role(document, 'fixora-api').surfaces[0].id = ['10', '0', '0', '1'].join('.')),
      (document) => (document.description = ['https', '://staging-api'].join('')),
      (document) => (document.description = ['*', 'fixora'].join('.')),
      (document) => (document.plan = { value: SAMPLES['GitHub token'], decided: 'OD-SEC-002-03' }),
      (document) => (role(document, 'homeowner-web').hostname = 'homeowner'),
      (document) => (role(document, 'fixora-api').secret = 'unset'),
    ];
    for (const mutate of cases) {
      const document = copy();
      mutate(document);
      assert.ok(
        forbiddenStrings(document, JSON.stringify(document, null, 2)).length > 0,
        mutate.toString(),
      );
    }
  });

  test('a secret shape anywhere in the file text fails, even outside a string value', () => {
    const text = `${baselineText}\n${SAMPLES['AWS access key identifier']}\n`;
    assert.ok(forbiddenStrings(baseline, text).some((problem) => problem.startsWith('line ')));
  });
});
