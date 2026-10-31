#!/usr/bin/env node
// Mechanical, read-only checks; no architecture approvals.
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join, resolve, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export function validateDocument(root, name) {
  const full = resolve(root, name);
  if (
    !['docs/implementation', 'docs/adr'].some((p) => name.startsWith(p + '/')) ||
    !name.endsWith('.md') ||
    name.split('/').includes('..')
  )
    throw new Error('Invalid planning path');
  const st = lstatSync(full);
  if (!st.isFile() || st.isSymbolicLink() || st.size > 250000)
    throw new Error(name + ': invalid file');
  const bytes = readFileSync(full);
  const body = bytes.toString('utf8');
  if (!Buffer.from(body, 'utf8').equals(bytes) || body.includes('\0'))
    throw new Error(name + ': invalid UTF-8');
  if (!/^#\s+\S/m.test(body)) throw new Error(name + ': missing heading');
  if (/^(<{7}|={7}|>{7})(?:\s|$)/m.test(body))
    throw new Error(name + ': unresolved conflict marker');
  for (const match of body.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
    const target = match[1].split('#')[0];
    if (!target || /^(https?:|mailto:)/.test(target)) continue;
    if (target.startsWith('/') || target.includes('\\') || target.includes('%2e'))
      throw new Error(name + ': unsafe relative link');
    const destination = resolve(dirname(full), target);
    if (relative(root, destination).startsWith('..'))
      throw new Error(name + ': link escapes repository');
  }
  if (name.startsWith('docs/adr/') && !name.endsWith('/README.md')) {
    const status = [...body.matchAll(/^\*\*Status:\*\*\s*(.+)$/gm)];
    if (
      status.length !== 1 ||
      !/^(Proposed|Accepted|Rejected|Superseded)(?:\s|$)/i.test(status[0][1])
    ) {
      throw new Error(name + ': missing or ambiguous ADR status');
    }
  }
  return name;
}
export function checkPlanningDocs(root) {
  const found = [];
  for (const folder of ['docs/implementation', 'docs/adr']) {
    const walk = (dir) => {
      for (const ent of readdirSync(resolve(root, dir), { withFileTypes: true })) {
        const name = join(dir, ent.name);
        if (ent.isDirectory()) walk(name);
        else if (ent.name.endsWith('.md')) found.push(validateDocument(root, name));
      }
    };
    walk(folder);
  }
  return found;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const files = checkPlanningDocs(process.cwd());
    console.log('Planning docs OK (' + files.length + ' files)');
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
