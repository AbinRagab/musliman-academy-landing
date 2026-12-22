import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

// Arabic labels come from the dashboard's own dictionary (src/dashboard/i18n/ar/*.ts).
export function arabicDictionary() {
  const dir = 'src/dashboard/i18n/ar';
  const arabic = new Map();
  fs.readdirSync(dir).filter((name) => name.endsWith('.ts') && name !== 'index.ts' && name !== 'plurals.ts').forEach((name) => {
    const file = path.join(dir, name);
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    (function collect(node) {
      if (ts.isVariableDeclaration(node) && node.initializer && ts.isObjectLiteralExpression(node.initializer)) {
        node.initializer.properties.forEach((property) => {
          if (ts.isPropertyAssignment(property) && ts.isStringLiteral(property.initializer)) arabic.set(property.name.text, property.initializer.text);
        });
      }
      ts.forEachChild(node, collect);
    })(source);
  });
  if (arabic.size < 1000) throw new Error(`Arabic dictionary looks incomplete (${arabic.size} entries)`);
  return (key) => {
    if (!arabic.has(key)) throw new Error(`No Arabic text for "${key}"`);
    return arabic.get(key);
  };
}
