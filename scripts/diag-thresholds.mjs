// 缺口评估：minScore / minCoverage 阈值能不能让负样本闭嘴（22 条样本，进程内跑，不刷 CLI）
import fs from 'node:fs';
import { ColdStore } from '../src/modules/coldstore/index.js';
import { loadInvertedIndex, searchIndexed } from '../src/modules/coldstore/index.js';

const root = 'A:\\tongwen\\self\\context\\billion-context\\coldstore';
const SAMPLE = 'A:\\tongwen\\handoff\\研究\\召回评测-样本-v1\\samples-v1.jsonl';
const rows = fs.readFileSync(SAMPLE, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const store = new ColdStore({ root });
const idx = loadInvertedIndex(root);
const topK = 20;

const stats = { pos: [], neg: [], bnd: [] };
for (const r of rows) {
  const res = searchIndexed(store, idx, { query: r.query, topK });
  const top = res.hits.map((h) => ({ score: h.norm, cov: h.coverage, slice: h.file }));
  stats[r.group].push({ id: r.id, top });
}

const q = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : null; };
for (const g of ['pos', 'neg', 'bnd']) {
  const scores = stats[g].map((x) => x.top[0]?.score ?? 0);
  const covs = stats[g].map((x) => x.top[0]?.cov ?? 0);
  console.log(`${g}: 首条 score p50=${q(scores, 50)} p90=${q(scores, 90)} | coverage p50=${q(covs, 50)} p90=${q(covs, 90)}`);
}

// 不同 minCoverage 下：还能命中几条 pos（首条/任意条），还能压掉几条 neg
for (const thr of [0, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]) {
  let posHit = 0;
  let negFP = 0;
  for (const r of rows) {
    const s = stats[r.group].find((x) => x.id === r.id);
    const alive = s.top.filter((t) => t.cov >= thr);
    if (r.group === 'pos' && alive.length) posHit++;
    if (r.group === 'neg' && alive.length) negFP++;
  }
  console.log(`minCoverage=${thr}: pos 有候选 ${posHit}/10，neg 仍误召回 ${negFP}/7`);
}
