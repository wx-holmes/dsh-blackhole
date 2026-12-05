#!/usr/bin/env node
/**
 * 去重样本报告（只读）：看这几天剪了多少、在多大上下文里剪的。
 *
 * 用法：node scripts/dedup-report.mjs [--days 3] [--file state/dedup-samples.jsonl]
 */
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const flag = (n, d) => {
  for (let i = 0; i < argv.length; i++) if (argv[i] === `--${n}`) return argv[i + 1] ?? d;
  return d;
};
const days = Number(flag('days', '3')) || 3;
const file = flag('file', 'A:\\dsh-home\\blackhole\\state\\dedup-samples.jsonl');
if (!fs.existsSync(file)) {
  console.log(`还没有样本：${file}`);
  process.exit(0);
}
const cut = Date.now() - days * 86400000;
const rows = fs
  .readFileSync(file, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => {
    try {
      return JSON.parse(l);
    } catch {
      return null;
    }
  })
  .filter((r) => r && Number(r.ts) >= cut);

const mb = (n) => `${(n / 1048576).toFixed(2)} MB`;
const pct = (n) => `${(Number(n) / 1048576 * 100).toFixed(1)}%`;
console.log(`样本 ${rows.length} 帧 / 最近 ${days} 天`);
const hits = rows.filter((r) => r.removed > 0);
console.log(`命中并剪：${hits.length} 次；共剪 ${hits.reduce((s, r) => s + r.removed, 0)} 块 / ${mb(hits.reduce((s, r) => s + r.charsSaved, 0))}`);
const bySession = new Map();
for (const r of rows) {
  const a = bySession.get(r.session) ?? { n: 0, hits: 0, removed: 0, chars: 0 };
  a.n += 1;
  if (r.removed > 0) a.hits += 1;
  a.removed += Number(r.removed ?? 0);
  a.chars += Number(r.charsSaved ?? 0);
  bySession.set(r.session, a);
}
for (const [s, a] of [...bySession].sort((x, y) => y[1].chars - x[1].chars).slice(0, 8)) {
  console.log(`  ${s.slice(0, 22)} 帧=${a.n} 剪=${a.hits} 块=${a.removed} ${mb(a.chars)}`);
}
for (const r of hits.slice(-5)) {
  console.log(`  ${new Date(Number(r.ts)).toISOString().slice(0, 19)}  surface=${pct(r.surface)} dup=${r.dupTokens} ratio=${(Number(r.ratio) * 100).toFixed(1)}% 剪=${r.removed} 块 ${mb(r.charsSaved)}`);
}
