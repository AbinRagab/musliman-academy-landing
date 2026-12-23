/* global console, process */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const dashboardRoot = path.resolve('src/dashboard');
const providerFile = path.join(dashboardRoot, 'i18n/DashboardLanguageProvider.tsx');
// JSX attributes and object properties whose string values are shown to people (and are passed through t()).
const visibleAttributeNames = new Set(['title', 'subtitle', 'label', 'description', 'trend', 'eyebrow', 'placeholder', 'aria-label', 'emptyTitle', 'emptyDescription', 'subject', 'empty', 'emptyText', 'emptyLabel']);
const visiblePropertyNames = new Set(['label', 'title', 'note', 'message', 'trend', 'description', 'eyebrow', 'subtitle', 'header', 'placeholder', 'emptyTitle', 'emptyDescription', 'definition', 'exportLabel', 'secondary', 'primary']);
const excludedFiles = new Set([
  providerFile,
  path.join(dashboardRoot, 'student/StudentSectionPage.tsx'),
  // Development-only component gallery (not in production builds).
  path.join(dashboardRoot, 'dev/ComponentGallery.tsx'),
]);

function listFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return listFiles(entryPath);
    // .tsx and .ts (navigation, KPI definitions); tests and the dictionary files are not UI.
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name) || excludedFiles.has(entryPath) || entryPath.includes(`${path.sep}i18n${path.sep}ar${path.sep}`)) return [];
    return [entryPath];
  });
}

function normalized(value) {
  return value.trim().replace(/\s+/g, ' ');
}

function isTranslatable(value) {
  // Example values (URLs, email addresses) are not text to translate.
  return /[A-Za-z]/.test(value) && value !== '&nbsp;' && !value.startsWith('VITE_') && !/^https?:\/\/|^\S+@\S+\.\S+$/.test(value);
}

// Attributes of plain HTML elements are never passed through t(): a string literal there is shown as written.
const nativeTextAttributes = new Set(['aria-label', 'placeholder', 'alt', 'title']);

// The Arabic dictionary lives in src/dashboard/i18n/ar/*.ts (one object literal per file).
const dictionaryDir = path.join(dashboardRoot, 'i18n/ar');
const dictionaryKeys = new Set();
const dictionaryFileLines = [];
for (const name of fs.readdirSync(dictionaryDir).filter((file) => file.endsWith('.ts') && file !== 'index.ts')) {
  const file = path.join(dictionaryDir, name);
  const source = fs.readFileSync(file, 'utf8');
  dictionaryFileLines.push([name, source.split('\n').length]);
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const collect = (node) => {
    if (ts.isPropertyAssignment(node) && (ts.isStringLiteral(node.name) || ts.isIdentifier(node.name))) dictionaryKeys.add(node.name.text);
    ts.forEachChild(node, collect);
  };
  collect(ast);
}
// L5: no translation file longer than 800 lines.
const oversized = dictionaryFileLines.filter(([, lines]) => lines > 800);

const usedKeys = new Map();
const rawJsxText = [];
const rawAttributes = [];

// String literals of an expression, through `a ? 'x' : 'y'` and `value || 'fallback'`.
function stringBranches(expression) {
  if (!expression) return [];
  // Single lowercase words in branches are codes or variants ('copper', 'class'), not text.
  if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) return /^[a-z_-]+$/.test(expression.text) ? [] : [expression];
  if (ts.isParenthesizedExpression(expression)) return stringBranches(expression.expression);
  if (ts.isConditionalExpression(expression)) return [...stringBranches(expression.whenTrue), ...stringBranches(expression.whenFalse)];
  if (ts.isBinaryExpression(expression) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(expression.operatorToken.kind)) return stringBranches(expression.right);
  return [];
}

function record(key, filePath, node, sourceFile) {
  const value = normalized(key);
  if (!isTranslatable(value)) return;
  const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  const locations = usedKeys.get(value) || [];
  locations.push(`${path.relative(process.cwd(), filePath)}:${position.line + 1}`);
  usedKeys.set(value, locations);
}

for (const filePath of listFiles(dashboardRoot)) {
  const source = fs.readFileSync(filePath, 'utf8');
  const sourceFile = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

  function visit(node) {
    if (ts.isJsxText(node) && isTranslatable(normalized(node.getText(sourceFile)))) {
      const parentName = ts.isJsxElement(node.parent) ? node.parent.openingElement.tagName.getText(sourceFile) : '';
      if (parentName === 'DashboardText') record(node.getText(sourceFile), filePath, node, sourceFile);
      else rawJsxText.push(`${path.relative(process.cwd(), filePath)}:${sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1}`);
    }

    if (ts.isCallExpression(node) && node.expression.getText(sourceFile) === 't' && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
      record(node.arguments[0].text, filePath, node.arguments[0], sourceFile);
    }

    if (ts.isJsxAttribute(node) && node.initializer && ts.isStringLiteral(node.initializer)) {
      const name = node.name.getText(sourceFile);
      const element = node.parent.parent; // JsxAttributes -> opening or self-closing element
      const tag = (ts.isJsxOpeningElement(element) || ts.isJsxSelfClosingElement(element)) ? element.tagName.getText(sourceFile) : '';
      const intrinsic = /^[a-z]/.test(tag);
      if (intrinsic && nativeTextAttributes.has(name) && isTranslatable(normalized(node.initializer.text))) {
        rawAttributes.push(`${path.relative(process.cwd(), filePath)}:${sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1} ${name}="${node.initializer.text}"`);
      } else if (!intrinsic && visibleAttributeNames.has(name)) {
        record(node.initializer.text, filePath, node.initializer, sourceFile);
      }
    }

    if (ts.isPropertyAssignment(node) && visiblePropertyNames.has(node.name.getText(sourceFile))) {
      stringBranches(node.initializer).forEach((literal) => record(literal.text, filePath, literal, sourceFile));
    }
    if (ts.isJsxAttribute(node) && node.initializer && ts.isJsxExpression(node.initializer) && node.initializer.expression
      && visibleAttributeNames.has(node.name.getText(sourceFile)) && ts.isConditionalExpression(node.initializer.expression)) {
      stringBranches(node.initializer.expression).forEach((literal) => record(literal.text, filePath, literal, sourceFile));
    }

    // Label helpers (functions whose name ends in "Label") return text that is shown through t().
    if (ts.isReturnStatement(node) && node.expression) {
      let owner = node.parent;
      while (owner && !ts.isFunctionDeclaration(owner) && !ts.isFunctionExpression(owner) && !ts.isArrowFunction(owner)) owner = owner.parent;
      const ownerName = owner && ts.isFunctionDeclaration(owner) && owner.name ? owner.name.text : '';
      if (/Label$/.test(ownerName)) stringBranches(node.expression).forEach((literal) => record(literal.text, filePath, literal, sourceFile));
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
}

// L4: dates, times and money follow the dashboard language through i18n/format.ts. A hard-coded 'en-US'
// is allowed only for values that are never shown (marked with a "machine-format:" comment on the line above).
const hardcodedLocale = [];
(function scanLocales(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) { scanLocales(entryPath); continue; }
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name) || entryPath.endsWith(path.join('i18n', 'format.ts'))) continue;
    const lines = fs.readFileSync(entryPath, 'utf8').split('\n');
    lines.forEach((line, index) => {
      // Also bare toLocale*String() calls: they follow the browser's locale (Arabic-Indic digits on Arabic systems).
      if ((/(Intl\.\w+Format\(|toLocale\w*String\()\s*['"](en|en-US|ar-EG)['"]/.test(line) || /['"]en-US['"]/.test(line) || /['"]ar-EG['"]/.test(line) || /toLocale(Date|Time)?String\(\)/.test(line)) && !/machine-format:/.test(lines[index - 1] || '')) hardcodedLocale.push(`${path.relative(process.cwd(), entryPath)}:${index + 1}`);
    });
  }
})(dashboardRoot);

const missing = [...usedKeys.keys()].filter((key) => !dictionaryKeys.has(key)).sort((a, b) => a.localeCompare(b));

if (rawJsxText.length) {
  console.error(`Unwrapped dashboard JSX text (${rawJsxText.length}):`);
  rawJsxText.forEach((location) => console.error(`- ${location}`));
}

if (rawAttributes.length) {
  console.error(`Untranslated HTML attributes (${rawAttributes.length}); use {t('…')}:`);
  rawAttributes.forEach((location) => console.error(`- ${location}`));
}

if (missing.length) {
  console.error(`Missing Arabic dashboard translations (${missing.length}):`);
  missing.forEach((key) => console.error(`- ${JSON.stringify(key)} (${usedKeys.get(key)[0]})`));
}

if (hardcodedLocale.length) {
  console.error(`Hard-coded or browser-locale formatting (${hardcodedLocale.length}); use i18n/format.ts:`);
  hardcodedLocale.forEach((location) => console.error(`- ${location}`));
}

if (oversized.length) console.error(`Translation files over 800 lines: ${oversized.map(([name, lines]) => `${name} (${lines})`).join(', ')}`);

if (rawJsxText.length || rawAttributes.length || missing.length || oversized.length || hardcodedLocale.length) process.exit(1);
console.log(`Dashboard i18n audit passed with ${usedKeys.size} translated UI strings.`);
