import { basename, extname } from 'node:path';
import ts from 'typescript';

import { browserGraph, describeBrowserModule } from '../browser-graph.js';
import { BUILD_TIME_ENV_PREFIX, NEXT_CONFIG_BASENAME } from '../constants.js';
import { createParseProgram } from '../imports.js';
import type { ScanResult } from '../scan.js';
import type { SourceFile } from '../source-files.js';
import { type Violation, violation } from '../violation.js';

/**
 * Two rules about environment values in web clients (FIX-SEC-001).
 *
 * `ARCH_BROWSER_ENV_READ`: a browser-bound module never reads `process.env`. Public values reach
 * a browser only as the runtime configuration the server loads through
 * `@fixora/platform-config/public` and delivers; nothing is read from the process in the browser.
 *
 * `ARCH_CLIENT_BUILD_TIME_ENV`: no source file of a web client names a `NEXT_PUBLIC_` key, and
 * its `next.config` declares no `env` property. Both are inlined into the bundle at build time by
 * Next.js, which FIX-PLAT-001 decision S-1 rules out. The check is static and conservative: it
 * sees string and template literals, identifiers and property names, and the literal `env`
 * property of the configuration object; a key assembled at runtime is not detected and is not
 * claimed to be.
 */

function isProcessIdentifier(node: ts.Expression): boolean {
  return ts.isIdentifier(node) && node.text === 'process';
}

/** `process.env`, `process['env']` and `const { env } = process`. */
function isProcessEnvRead(node: ts.Node): boolean {
  if (ts.isPropertyAccessExpression(node)) {
    return isProcessIdentifier(node.expression) && node.name.text === 'env';
  }
  if (ts.isElementAccessExpression(node)) {
    return (
      isProcessIdentifier(node.expression) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      node.argumentExpression.text === 'env'
    );
  }
  if (ts.isVariableDeclaration(node)) {
    return (
      node.initializer !== undefined &&
      isProcessIdentifier(node.initializer) &&
      ts.isObjectBindingPattern(node.name) &&
      node.name.elements.some((element) => {
        const property = element.propertyName ?? element.name;
        return ts.isIdentifier(property) && property.text === 'env';
      })
    );
  }
  return false;
}

function lineOf(sourceFile: ts.SourceFile, node: ts.Node): number {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

export function browserEnvReadRule(scan: ScanResult): Violation[] {
  const violations: Violation[] = [];
  for (const pkg of scan.packages) {
    if (!pkg.webClient) continue;
    const graph = browserGraph(scan, pkg);
    violations.push(...graph.failures);
    const modules = [...graph.modules.values()];
    if (modules.length === 0) continue;
    const program = createParseProgram(modules.map((module) => module.file.absolute));
    for (const module of modules) {
      const sourceFile = program.getSourceFile(module.file.absolute);
      if (sourceFile === undefined) {
        violations.push(
          violation('ARCH_SCAN_FAILED', 'file was not parsed by the TypeScript compiler', {
            path: module.file.path,
          }),
        );
        continue;
      }
      const visit = (node: ts.Node): void => {
        if (isProcessEnvRead(node)) {
          violations.push(
            violation(
              'ARCH_BROWSER_ENV_READ',
              `${describeBrowserModule(pkg, module)} reads process.env; a browser receives public configuration only as the runtime values the server loads through @fixora/platform-config/public and delivers`,
              { path: module.file.path, line: lineOf(sourceFile, node) },
            ),
          );
        }
        ts.forEachChild(node, visit);
      };
      visit(sourceFile);
    }
  }
  return violations;
}

/** The text of a literal, identifier or property name, where a build-time key could be spelled. */
function spelledText(node: ts.Node): string | null {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) return node.text;
  if (ts.isIdentifier(node)) return node.text;
  return null;
}

function isNextConfig(file: SourceFile): boolean {
  const name = basename(file.path);
  return basename(name, extname(name)) === NEXT_CONFIG_BASENAME;
}

/** A property named `env` in an object literal: Next.js inlines its values into every bundle. */
function isEnvProperty(node: ts.Node): boolean {
  if (!ts.isPropertyAssignment(node) && !ts.isShorthandPropertyAssignment(node)) return false;
  const { name } = node;
  return (ts.isIdentifier(name) || ts.isStringLiteral(name)) && name.text === 'env';
}

export function clientBuildTimeEnvRule(scan: ScanResult): Violation[] {
  const violations: Violation[] = [];
  for (const pkg of scan.packages) {
    if (!pkg.webClient) continue;
    const files = scan.files.filter((file) => file.pkg === pkg);
    if (files.length === 0) continue;
    const program = createParseProgram(files.map((file) => file.absolute));
    for (const file of files) {
      const sourceFile = program.getSourceFile(file.absolute);
      if (sourceFile === undefined) {
        violations.push(
          violation('ARCH_SCAN_FAILED', 'file was not parsed by the TypeScript compiler', {
            path: file.path,
          }),
        );
        continue;
      }
      const nextConfig = isNextConfig(file);
      const visit = (node: ts.Node): void => {
        if (spelledText(node)?.includes(BUILD_TIME_ENV_PREFIX) === true) {
          violations.push(
            violation(
              'ARCH_CLIENT_BUILD_TIME_ENV',
              `web client ${pkg.name} names a ${BUILD_TIME_ENV_PREFIX} key; Next.js would inline its value into the bundle at build time, and browser-visible configuration is PUBLIC_* runtime configuration read by the server (FIX-PLAT-001 S-1)`,
              { path: file.path, line: lineOf(sourceFile, node) },
            ),
          );
        }
        if (nextConfig && isEnvProperty(node)) {
          violations.push(
            violation(
              'ARCH_CLIENT_BUILD_TIME_ENV',
              `web client ${pkg.name} declares an "env" property in its Next.js configuration; Next.js inlines those values into every bundle at build time`,
              { path: file.path, line: lineOf(sourceFile, node) },
            ),
          );
        }
        ts.forEachChild(node, visit);
      };
      visit(sourceFile);
    }
  }
  return violations;
}
