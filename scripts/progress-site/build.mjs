#!/usr/bin/env node
/**
 * Fixora co-founder progress site builder (governance tooling, see README.md).
 *
 * Renders docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md into a static, script-free website for
 * Cloudflare Workers Static Assets. The Markdown report stays the single source of truth; the
 * output is derived presentation, regenerated on every build and never committed or hand-edited.
 *
 *   node scripts/progress-site/build.mjs [--out <dir>] [--root <dir>] [--report <file>] [--json]
 *
 * The build is deterministic: the same report and the same source files always produce the same
 * bytes. It reads nothing but the report and its own static files (no git, no environment, no
 * network, no clock) and it fails closed: nothing is written unless the report parses, the
 * structure the site relies on is present, and the input and output guards pass.
 *
 * Exit codes: 0 built, 1 findings (nothing written), 2 usage or unexpected error.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { EXPECTED_OUTPUT_FILES, guardOutput, guardSource } from './output-guard.mjs';
import { renderSite } from './render.mjs';
import { REPORT_PATH, parseReport } from './report-model.mjs';

const here = dirname(fileURLToPath(import.meta.url));

/** Repository root, derived from this file's location so the build is independent of cwd. */
export const DEFAULT_ROOT = resolve(here, '..', '..');
/** Generated output; git-ignored through the repository-wide `dist/` pattern. */
export const DEFAULT_OUT = join(here, 'dist');
/** Files copied verbatim (line endings normalised) next to the generated index.html. */
export const STATIC_FILES = Object.freeze({
  'site.css': join(here, 'site.css'),
  '404.html': join(here, 'static', '404.html'),
  _headers: join(here, 'static', '_headers'),
});

const normalizeNewlines = (text) => text.replace(/\r\n?/g, '\n');

export class BuildError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'BuildError';
    this.code = code;
  }
}

/**
 * Reads and validates the report, renders the site and runs the guards, without touching the
 * output directory. Returns `{ ok, findings, files, summary }`; `files` is null unless `ok`.
 */
export function generate({ root = DEFAULT_ROOT, report = join(root, REPORT_PATH) } = {}) {
  const reportPath = resolve(report);
  if (!existsSync(reportPath)) {
    return {
      ok: false,
      findings: [
        { code: 'SITE_REPORT_MISSING', message: `authoritative report not found: ${reportPath}` },
      ],
      files: null,
      summary: null,
    };
  }
  const text = normalizeNewlines(readFileSync(reportPath, 'utf8'));
  const findings = [...guardSource(text)];
  const parsed = parseReport(text);
  findings.push(...parsed.findings);
  if (findings.length > 0) return { ok: false, findings, files: null, summary: null };

  const files = { 'index.html': renderSite(parsed.model) };
  for (const [name, path] of Object.entries(STATIC_FILES)) {
    if (!existsSync(path)) {
      findings.push({ code: 'SITE_STATIC_FILE_MISSING', message: `static file missing: ${path}` });
      continue;
    }
    files[name] = normalizeNewlines(readFileSync(path, 'utf8'));
  }
  if (findings.length > 0) return { ok: false, findings, files: null, summary: null };

  const outputFindings = guardOutput(files);
  if (outputFindings.length > 0) {
    return { ok: false, findings: outputFindings, files: null, summary: null };
  }
  const lastUpdated =
    parsed.model.identity.find((row) => row.label.toLowerCase() === 'last updated')?.text ?? null;
  return {
    ok: true,
    findings: [],
    files,
    summary: {
      report: reportPath,
      lastUpdated,
      mainSha: parsed.model.claims.mainSha,
      sections: parsed.model.sections.length,
      bytes: Object.fromEntries(
        Object.entries(files).map(([name, content]) => [name, Buffer.byteLength(content, 'utf8')]),
      ),
    },
  };
}

/**
 * Writes the generated files. Refuses to touch a directory that holds files this build does not
 * own, so a mistaken `--out` can never delete unrelated work. Dotfiles are ignored, not deleted.
 */
export function writeOutput(out, files) {
  const outDir = resolve(out);
  if (existsSync(outDir)) {
    const foreign = readdirSync(outDir).filter(
      (name) => !name.startsWith('.') && !EXPECTED_OUTPUT_FILES.includes(name),
    );
    if (foreign.length > 0) {
      throw new BuildError(
        'SITE_OUTPUT_DIR_UNSAFE',
        `output directory ${outDir} contains files this build does not own: ${foreign.join(', ')}`,
      );
    }
    for (const name of EXPECTED_OUTPUT_FILES) rmSync(join(outDir, name), { force: true });
  }
  mkdirSync(outDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(outDir, name), content, 'utf8');
  }
  return outDir;
}

function usage() {
  return [
    'progress-site builder',
    '',
    'Usage: node scripts/progress-site/build.mjs [--out <dir>] [--root <dir>] [--report <file>] [--json]',
    '',
    `  --out <dir>      output directory (default: ${DEFAULT_OUT})`,
    '  --root <dir>     repository root holding the report (default: this repository)',
    `  --report <file>  report to render (default: <root>/${REPORT_PATH})`,
    '  --json           print the result as JSON instead of human-readable lines',
    '  --help           show this message',
  ].join('\n');
}

export function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      out: { type: 'string', default: DEFAULT_OUT },
      root: { type: 'string', default: DEFAULT_ROOT },
      report: { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    strict: true,
  });
  if (values.help) {
    console.log(usage());
    return 0;
  }

  const root = resolve(values.root);
  const result = generate({ root, report: values.report ?? join(root, REPORT_PATH) });
  let out = null;
  if (result.ok) {
    try {
      out = writeOutput(values.out, result.files);
    } catch (error) {
      if (!(error instanceof BuildError)) throw error;
      result.ok = false;
      result.findings = [{ code: error.code, message: error.message }];
    }
  }

  if (values.json) {
    console.log(
      JSON.stringify(
        { ok: result.ok, out, summary: result.summary, findings: result.findings },
        null,
        2,
      ),
    );
    return result.ok ? 0 : 1;
  }
  for (const finding of result.findings) {
    const where = finding.line === undefined ? '' : `[line ${finding.line}] `;
    console.error(`progress-site FAIL ${finding.code} ${where}${finding.message}`);
  }
  if (!result.ok) {
    console.error(`progress-site FAIL ${result.findings.length} finding(s); nothing was written`);
    return 1;
  }
  const total = Object.values(result.summary.bytes).reduce((sum, bytes) => sum + bytes, 0);
  console.log(
    `progress-site OK wrote ${Object.keys(result.files).length} files (${total} bytes) to ${out}: report last updated ${result.summary.lastUpdated ?? 'unknown'}, main ${result.summary.mainSha.slice(0, 7)}, ${result.summary.sections} sections`,
  );
  return 0;
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`progress-site ERROR ${error.message}`);
    console.error(usage());
    process.exitCode = 2;
  }
}
