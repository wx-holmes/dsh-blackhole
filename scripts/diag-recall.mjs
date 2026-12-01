// 召回诊断（一次性）：看每个正样本的期望片「在不在候选里、排第几、词到底有没有出现在片里」。
// 用法：node scripts/diag-recall.mjs [--top 20]
import fs from 'node:fs';
import { ColdStore } from '../src/modules/coldstore/index.js';

const argv = process.argv.slice(2);
const topK = Number(argv[argv.indexOf('--top') + 1] > 0 ? argv[argv.indexOf('--top') + 1] : 20);
const SAMPLE = 'A:\\tongwen\\handoff\\研究\\召回评测-样本-v1\\samples-v1.jsonl';
const root = 'A:\\tongwen\\self\\context\\billion-context\\coldstore';

const rows = fs
  .readFileSync(SAMPLE, 'utf8')
  .trim()
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l));

const store = new ColdStore({ root });
const lines = [];

for (const row of rows.filter((r) => r.group === 'pos')) {
  const exp = row.expected;
  const result = store.searchSpans({ query: row.query, topK });
  const idx = result.hits.findIndex(
    (h) => h.session === exp.session && h.seqFrom <= exp.seqFrom && h.seqTo >= exp.seqFrom
  );
  // 期望片里到底有没有 query 词？
  const expRow = store
    .manifest()
    .find((r) => r.session === exp.session && r.seqFrom <= exp.seqFrom && r.seqTo >= exp.seqFrom);
  lines.push(
    [
      row.id,
      idx >= 0 ? `rank=${idx + 1}` : 'MISS',
      `tokens=${result.effectiveTokens.length}/${result.tokens.length}`,
      `slice=${expRow ? `${expRow.seqFrom}-${expRow.seqTo}` : '无'}`,
      `top1=${result.hits[0] ? `${result.hits[0].session.slice(0, 22)}#${result.hits[0].seqFrom}` : 'none'}`,
    ].join('  ')
  );
}

console.log(lines.join('\n'));
