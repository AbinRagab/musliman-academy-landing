/* global console, process, document, Image, Buffer */
// Compares two screenshot sets from capture-dashboard-screens.mjs and writes
// <report>/index.html (before | after | difference) plus side-by-side PNGs.
//   node scripts/compare-dashboard-screens.mjs <beforeDir> <afterDir> <reportDir>
// Pixels count as different when any channel differs by more than 24 (ignores anti-aliasing noise).
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const [beforeDir, afterDir, reportDir] = process.argv.slice(2).map((p) => p && path.resolve(p));
if (!beforeDir || !afterDir || !reportDir) throw new Error('usage: compare-dashboard-screens.mjs <before> <after> <report>');
fs.mkdirSync(path.join(reportDir, 'pairs'), { recursive: true });
const files = fs.readdirSync(afterDir).filter((f) => f.endsWith('.png')).sort();
// Action inventories (when both captures recorded them): controls removed or added per screen.
const manifestOf = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')); } catch { return { files: [] }; } };
const actionsBefore = new Map(manifestOf(beforeDir).files.filter((f) => f.actions).map((f) => [f.file, f.actions]));
const actionsAfter = new Map(manifestOf(afterDir).files.filter((f) => f.actions).map((f) => [f.file, f.actions]));
const actionDiff = (file) => {
  const a = actionsBefore.get(file); const b = actionsAfter.get(file);
  if (!a || !b) return null;
  return { removed: a.filter((x) => !b.includes(x)), added: b.filter((x) => !a.includes(x)) };
};
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage();
await page.setContent('<html><body></body></html>');
const rows = [];
for (const file of files) {
  const beforePath = path.join(beforeDir, file);
  if (!fs.existsSync(beforePath)) { rows.push({ file, status: 'new' }); continue; }
  const a = fs.readFileSync(beforePath).toString('base64');
  const b = fs.readFileSync(path.join(afterDir, file)).toString('base64');
  const result = await page.evaluate(async ({ a, b }) => {
    const load = (src) => new Promise((resolve, reject) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = reject; img.src = `data:image/png;base64,${src}`; });
    const [ia, ib] = await Promise.all([load(a), load(b)]);
    const w = Math.max(ia.width, ib.width); const h = Math.max(ia.height, ib.height);
    const canvas = (img) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); if (img) x.drawImage(img, 0, 0); return x; };
    const ca = canvas(ia); const cb = canvas(ib);
    const da = ca.getImageData(0, 0, w, h).data; const db = cb.getImageData(0, 0, w, h).data;
    const diff = canvas(null); const dd = diff.createImageData(w, h);
    let changed = 0;
    for (let i = 0; i < da.length; i += 4) {
      const delta = Math.max(Math.abs(da[i] - db[i]), Math.abs(da[i + 1] - db[i + 1]), Math.abs(da[i + 2] - db[i + 2]));
      if (delta > 24) { changed += 1; dd.data[i] = 220; dd.data[i + 1] = 38; dd.data[i + 2] = 38; dd.data[i + 3] = 255; }
      else { const g = 255 - (255 - db[i]) * 0.15; dd.data[i] = g; dd.data[i + 1] = g; dd.data[i + 2] = g; dd.data[i + 3] = 255; }
    }
    diff.putImageData(dd, 0, 0);
    // Side-by-side: before | after, with labels.
    const gap = 24; const label = 34;
    const pair = document.createElement('canvas'); pair.width = w * 2 + gap; pair.height = h + label;
    const p = pair.getContext('2d'); p.fillStyle = '#e9ecef'; p.fillRect(0, 0, pair.width, pair.height);
    p.fillStyle = '#0b1f3a'; p.font = 'bold 18px sans-serif'; p.fillText('Before', 8, 24); p.fillText('After', w + gap + 8, 24);
    p.drawImage(ca.canvas, 0, label); p.drawImage(cb.canvas, w + gap, label);
    return { changed, total: w * h, sizeA: [ia.width, ia.height], sizeB: [ib.width, ib.height],
      diff: diff.canvas.toDataURL('image/png').split(',')[1], pair: changed ? pair.toDataURL('image/png').split(',')[1] : null };
  }, { a, b });
  const ratio = result.changed / result.total;
  const stem = file.replace(/\.png$/, '');
  if (result.changed) {
    fs.writeFileSync(path.join(reportDir, 'pairs', `${stem}__diff.png`), Buffer.from(result.diff, 'base64'));
    fs.writeFileSync(path.join(reportDir, 'pairs', `${stem}__before-after.png`), Buffer.from(result.pair, 'base64'));
  }
  rows.push({ file, status: result.changed ? 'changed' : 'identical', changedPixels: result.changed, ratio, sizeBefore: result.sizeA, sizeAfter: result.sizeB, actions: actionDiff(file) });
}
await browser.close();
const pct = (r) => (r.ratio * 100).toFixed(r.ratio < 0.001 ? 3 : 2);
const html = `<!doctype html><meta charset="utf-8"><title>Screenshot comparison</title>
<style>body{font:14px system-ui;margin:24px;color:#10243f}table{border-collapse:collapse}td,th{border:1px solid #ccd;padding:4px 8px}tr.changed{background:#fff6e8}img{max-width:420px;border:1px solid #ccd}</style>
<h1>Screenshot comparison</h1><p>Before: ${beforeDir}<br>After: ${afterDir}<br>${rows.filter((r) => r.status === 'changed').length} changed, ${rows.filter((r) => r.status === 'identical').length} identical, ${rows.filter((r) => r.status === 'new').length} new.</p>
<table><tr><th>Screen</th><th>Changed pixels</th><th>Size before → after</th><th>Before | After</th><th>Difference</th><th>Controls removed / added</th></tr>
${rows.map((r) => `<tr class="${r.status}"><td>${r.file}</td><td>${r.status === 'changed' ? `${pct(r)}%` : r.status}</td><td>${r.sizeBefore ? `${r.sizeBefore.join('×')} → ${r.sizeAfter.join('×')}` : ''}</td>
<td>${r.status === 'changed' ? `<a href="pairs/${r.file.replace('.png', '__before-after.png')}"><img loading="lazy" src="pairs/${r.file.replace('.png', '__before-after.png')}"></a>` : ''}</td>
<td>${r.status === 'changed' ? `<a href="pairs/${r.file.replace('.png', '__diff.png')}"><img loading="lazy" src="pairs/${r.file.replace('.png', '__diff.png')}"></a>` : ''}</td>
<td>${r.actions ? `${r.actions.removed.map((x) => `<div style="color:#9b2c2c">− ${x.replace(/</g, '&lt;')}</div>`).join('')}${r.actions.added.map((x) => `<div style="color:#0f6841">+ ${x.replace(/</g, '&lt;')}</div>`).join('')}` : ''}</td></tr>`).join('\n')}
</table>`;
fs.writeFileSync(path.join(reportDir, 'index.html'), html);
fs.writeFileSync(path.join(reportDir, 'summary.json'), JSON.stringify(rows, null, 2));
console.log(`${rows.filter((r) => r.status === 'changed').length} changed / ${rows.length} -> ${path.join(reportDir, 'index.html')}`);
