import fs from 'node:fs';
import path from 'node:path';
import { ColdStore, tokenizeQuery } from '../src/modules/coldstore/index.js';
const store = new ColdStore({ root: 'A:\\tongwen\\self\\context\\billion-context\\coldstore' });
const rows = store.manifest();
const texts = rows.map((r) => store.plainText(r, true));
const tokens = tokenizeQuery('克劳德的救赎 用的是什么模型');
const escaped = [...tokens].sort((a, b) => b.length - a.length).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const src = escaped.join('|');
function bench(label, fn) { const t = Date.now(); const r = fn(); console.log(label, Date.now() - t, 'ms', r); }
bench('indexOf x tokens', () => {
  let n = 0;
  for (const text of texts) for (const tok of tokens) { let at = text.indexOf(tok); while (at >= 0) { n += 1; at = text.indexOf(tok, at + tok.length); } }
  return n;
});
bench('regex non-lookahead', () => {
  let n = 0;
  for (const text of texts) { const re = new RegExp(`(${src})`, 'g'); while (re.exec(text) !== null) n += 1; }
  return n;
});
bench('regex lookahead', () => {
  let n = 0;
  for (const text of texts) { const re = new RegExp(`(?=(${src}))`, 'g'); let m; while ((m = re.exec(text)) !== null) { n += 1; re.lastIndex = m.index + 1; } }
  return n;
});
