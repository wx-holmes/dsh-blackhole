// 量一下语料规模和 2-gram 分布，给倒排索引定格式（临时脚本，量完可删）
import fs from 'node:fs';
import { ColdStore } from '../src/modules/coldstore/index.js';

const root = process.env.BLACKHOLE_COLD_STORE || 'A:\\tongwen\\self\\context\\billion-context\\coldstore';
const store = new ColdStore({ root });
const t0 = Date.now();
const corpus = store.corpus(true);
console.log(`corpus: ${(corpus.text.length / 1e6).toFixed(1)}M chars, ${Object.keys(corpus.idx).length} slices, load ${Date.now() - t0}ms`);

const df = new Map(); // bigram -> slice count
const sizes = [];
const t1 = Date.now();
for (const [file, [at, len]] of Object.entries(corpus.idx)) {
  const text = corpus.text.slice(at, at + len).toLowerCase();
  const seen = new Set();
  for (let i = 0; i + 2 <= text.length; i++) {
    const a = text.charCodeAt(i), b = text.charCodeAt(i + 1);
    // 只收中文/字母数字的组合，标点空白跳过（和 tokenizeQuery 对齐）
    if (a < 0x4e00 || a > 0x9fff) continue;
    const g = text.slice(i, i + 2);
    if (!seen.has(g)) { seen.add(g); df.set(g, (df.get(g) ?? 0) + 1); }
  }
  sizes.push([file, len, seen.size]);
}
const pairs = [...df.values()].reduce((n, v) => n + v, 0);
const hist = { '1': 0, '2': 0, '3-5': 0, '6-20': 0, '21-100': 0, '>100': 0 };
for (const v of df.values()) {
  if (v === 1) hist['1']++; else if (v === 2) hist['2']++; else if (v <= 5) hist['3-5']++;
  else if (v <= 20) hist['6-20']++; else if (v <= 100) hist['21-100']++; else hist['>100']++;
}
console.log(`distinct bigrams: ${df.size}, (bigram,slice) pairs: ${pairs}, tokenize ${Date.now() - t1}ms`);
console.log('df histogram:', hist);
sizes.sort((a, b) => b[2] - a[2]);
console.log('top slices by distinct bigrams:', sizes.slice(0, 5).map((s) => `${s[0].slice(-16)}=${s[2]}`).join(' '));
console.log('avg distinct per slice:', Math.round(sizes.reduce((n, s) => n + s[2], 0) / sizes.length));
const est = (pairs * 2.2 + df.size * 8) / 1e6;
console.log(`rough index size: ${est.toFixed(1)}MB`);
