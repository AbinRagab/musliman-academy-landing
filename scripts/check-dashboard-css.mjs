/* global console, process */
// Dashboard stylesheet rules (Phase 2 design system), run in CI:
//  T1  no colour literals (hex, rgb()/rgba()/hsl() with numbers) outside tokens.css
//  T2  media queries use only the five breakpoints
//  T3  no physical left/right properties; use logical ones (inline-start / inline-end).
//      A deliberate exception needs a trailing comment on the same declaration: /* physical-ok: <reason> */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'src/dashboard/styles');
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.css'));
const allowedMax = new Set([479, 767, 1023, 1279, 1439, 479.98, 767.98, 1023.98, 1279.98, 1439.98]);
const allowedMin = new Set([480, 768, 1024, 1280, 1440]);
const physicalProp = /^(margin|padding|border)-(left|right)(-.+)?$|^(left|right)$|^border-(top|bottom)-(left|right)-radius$/;
const problems = [];

// Walks declarations and @-rule preludes with their line numbers; comments are kept with the
// declaration they follow so a physical-ok note on the same line is seen.
function walk(text, onDecl, onPrelude) {
  let i = 0; let line = 1; let depth = 0; let buf = ''; let start = 1;
  while (i < text.length) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2) + 2; const comment = text.slice(i, end);
      buf += comment; line += (comment.match(/\n/g) || []).length; i = end; continue;
    }
    if (c === '{') { onPrelude(buf, start); buf = ''; depth++; i++; start = line; continue; }
    if (c === ';' || c === '}') {
      // A trailing same-line comment after ';' belongs to this declaration.
      let tail = '';
      if (c === ';') { const m = /^[ \t]*\/\*[^\n]*?\*\//.exec(text.slice(i + 1)); if (m) tail = m[0]; }
      if (depth > 0 && buf.includes(':')) onDecl(buf + tail, start);
      buf = ''; if (c === '}') depth--; i++; start = line; continue;
    }
    if (c === '\n') line++;
    if (!buf.trim()) start = line;
    buf += c; i++;
  }
}

for (const file of files) {
  const text = fs.readFileSync(path.join(dir, file), 'utf8');
  walk(text, (raw, line) => {
    const allow = /physical-ok:\s*\S/.test(raw);
    const decl = raw.replace(/\/\*[\s\S]*?\*\//g, '').trim();
    const k = decl.indexOf(':'); const prop = decl.slice(0, k).trim().toLowerCase(); const value = decl.slice(k + 1).trim();
    if (file !== 'tokens.css') {
      if (/#[0-9a-fA-F]{3,8}\b/.test(value)) problems.push(`${file}:${line} T1 colour literal: ${decl}`);
      if (/\b(rgba?|hsla?)\(\s*[\d.]/.test(value)) problems.push(`${file}:${line} T1 colour literal: ${decl}`);
    }
    const physical = physicalProp.test(prop)
      || (/^(text-align|float|clear)$/.test(prop) && /\b(left|right)\b/.test(value))
      || (prop === 'inset' && (() => { const parts = value.split(/\s+/); return parts.length === 4 && parts[1] !== parts[3]; })())
      || (prop === 'border-radius' && !value.includes('/') && (() => { const p = value.split(/\s+/); return (p.length === 4 && (p[0] !== p[1] || p[3] !== p[2])) || (p.length === 3 && p[0] !== p[1]) || (p.length === 2 && p[0] !== p[1]); })());
    if (physical && !allow) problems.push(`${file}:${line} T3 physical property: ${decl}`);
  }, (prelude, line) => {
    if (!/@media/.test(prelude)) return;
    for (const m of prelude.matchAll(/\(\s*(max|min)-width:\s*([\d.]+)px\s*\)/g)) {
      const n = Number(m[2]);
      if (!(m[1] === 'max' ? allowedMax : allowedMin).has(n)) problems.push(`${file}:${line} T2 breakpoint ${m[1]}-width ${n}px (allowed: max ${[...allowedMax].join('/')}, min ${[...allowedMin].join('/')})`);
    }
  });
}
if (problems.length) {
  console.error(problems.join('\n'));
  console.error(`\nDashboard CSS check failed: ${problems.length} problem(s).`);
  process.exit(1);
}
console.log(`Dashboard CSS check passed (${files.length} files).`);
