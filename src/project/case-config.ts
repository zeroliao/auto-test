import ts from 'typescript';

export function editTypeScriptCases(source: string, ids: ReadonlySet<string>, paths: ReadonlySet<string>): string | undefined {
  return editTypeScriptEntities(source, 'cases', ids, paths);
}

export function editTypeScriptGroups(source: string, ids: ReadonlySet<string>, paths: ReadonlySet<string>): string | undefined {
  return editTypeScriptEntities(source, 'groups', ids, paths);
}

function editTypeScriptEntities(source: string, propertyName: 'cases' | 'groups', ids: ReadonlySet<string>, paths: ReadonlySet<string>): string | undefined {
  const file = ts.createSourceFile('autotest.config.ts', source, ts.ScriptTarget.Latest, true);
  const declarations = file.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []);
  function unwrap(expression: ts.Expression | undefined, seen = new Set<string>()): ts.Expression | undefined {
    if (!expression) return undefined;
    if (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression)) return unwrap(expression.expression, seen);
    if (ts.isIdentifier(expression) && !seen.has(expression.text)) {
      seen.add(expression.text);
      return unwrap(declarations.find(node => ts.isIdentifier(node.name) && node.name.text === expression.text)?.initializer, seen);
    }
    return expression;
  }

  const exported = file.statements.find(ts.isExportAssignment);
  const config = unwrap(exported?.expression);
  const root = config && ts.isCallExpression(config) && config.arguments.length === 1 ? unwrap(config.arguments[0]) : config;
  const property = root && ts.isObjectLiteralExpression(root)
    ? root.properties.find(node => (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node))
      && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) && node.name.text === propertyName)
    : undefined;
  const cases = unwrap(property && ts.isPropertyAssignment(property) ? property.initializer : property && ts.isShorthandPropertyAssignment(property) ? property.name : undefined);
  const removed: ts.Node[] = [];
  const matched = new Set<string>();
  if (cases && ts.isObjectLiteralExpression(cases)) {
    for (const node of cases.properties) {
      if (node.name && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) && ids.has(node.name.text)) {
        removed.push(node);
        matched.add(node.name.text);
      }
    }
  } else if (cases && ts.isArrayLiteralExpression(cases)) {
    for (const node of cases.elements) if (ts.isStringLiteralLike(node) && paths.has(node.text)) {
      removed.push(node);
      matched.add(node.text);
    }
  }
  if (matched.size !== ids.size + paths.size) {
    if (!exported || exported.isExportEquals) return undefined;
    const assignment = exported.expression;
    const filter = ids.size
      ? `Object.fromEntries(Object.entries(config.${propertyName}).filter(([id]) => !${JSON.stringify([...ids])}.includes(id)))`
      : `config.${propertyName}.filter((path) => !${JSON.stringify([...paths])}.includes(path))`;
    const expression = `((config) => ({ ...config, ${propertyName}: ${filter} }))(${assignment.getText(file)})`;
    return source.slice(0, assignment.getStart(file)) + expression + source.slice(assignment.end);
  }

  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, source);
  let content = source;
  for (const node of removed.reverse()) {
    scanner.setTextPos(node.end);
    const end = scanner.scan() === ts.SyntaxKind.CommaToken ? scanner.getTextPos() : node.end;
    content = content.slice(0, node.getStart(file)) + content.slice(end);
  }
  return content;
}
