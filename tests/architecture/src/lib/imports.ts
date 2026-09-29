import ts from 'typescript';

/**
 * The import forms the scanner recognises (FIX-REPO-005 approved scope). Anything else that could
 * load a module, such as a specifier built at runtime, is reported as a scan failure rather than
 * ignored, so the suite fails closed.
 */
export type ImportForm =
  'import' | 'export-from' | 'import-equals' | 'import-type' | 'dynamic-import' | 'require';

export interface ImportRef {
  readonly specifier: string;
  readonly line: number;
  readonly form: ImportForm;
  /** `import type`, `export type ... from`, `import type x = require()` and `import('x')` in type positions. */
  readonly typeOnly: boolean;
}

export interface ParseProblem {
  readonly line: number;
  readonly message: string;
}

export interface ParsedImports {
  readonly imports: readonly ImportRef[];
  readonly problems: readonly ParseProblem[];
}

/**
 * Parse-only compiler options: every root file is parsed, nothing is resolved, no lib or type
 * directive is loaded, nothing is emitted. Syntax is checked; types are not.
 */
const PARSE_OPTIONS: ts.CompilerOptions = {
  allowJs: true,
  noResolve: true,
  noLib: true,
  types: [],
  noEmit: true,
  skipLibCheck: true,
  jsx: ts.JsxEmit.Preserve,
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
};

export function createParseProgram(rootNames: readonly string[]): ts.Program {
  return ts.createProgram({ rootNames: [...rootNames], options: PARSE_OPTIONS });
}

/** Module specifiers of one parsed file, with syntax errors and unanalysable specifiers as problems. */
export function extractImports(program: ts.Program, sourceFile: ts.SourceFile): ParsedImports {
  const imports: ImportRef[] = [];
  const problems: ParseProblem[] = [];
  const lineOf = (position: number): number =>
    sourceFile.getLineAndCharacterOfPosition(position).line + 1;

  for (const diagnostic of program.getSyntacticDiagnostics(sourceFile)) {
    problems.push({
      line: lineOf(diagnostic.start),
      message: `syntax error: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`,
    });
  }

  const record = (
    expression: ts.Node,
    form: ImportForm,
    typeOnly: boolean,
    node: ts.Node,
  ): void => {
    const line = lineOf(node.getStart(sourceFile));
    if (ts.isStringLiteralLike(expression)) {
      imports.push({ specifier: expression.text, line, form, typeOnly });
    } else {
      problems.push({
        line,
        message: `${form} has a module specifier that is not a string literal, so it cannot be checked`,
      });
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const typeOnly = node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword;
      record(node.moduleSpecifier, 'import', typeOnly, node);
    } else if (ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier !== undefined) {
        record(node.moduleSpecifier, 'export-from', node.isTypeOnly, node);
      }
    } else if (ts.isImportEqualsDeclaration(node)) {
      if (ts.isExternalModuleReference(node.moduleReference)) {
        record(node.moduleReference.expression, 'import-equals', node.isTypeOnly, node);
      }
    } else if (ts.isImportTypeNode(node)) {
      const literal = ts.isLiteralTypeNode(node.argument) ? node.argument.literal : node.argument;
      record(literal, 'import-type', true, node);
    } else if (ts.isCallExpression(node)) {
      const [first] = node.arguments;
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        record(first ?? node, 'dynamic-import', false, node);
      } else if (ts.isIdentifier(node.expression) && node.expression.text === 'require') {
        record(first ?? node, 'require', false, node);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  return { imports, problems };
}
