#!/usr/bin/env node
/**
 * 观察台（只读）：一次看齐所有实验信号，不用到处翻。
 *
 * 用法：node scripts/observation-status.mjs [--days 3]
 *
 * 读：dedup-samples / events.jsonl / layout-experiment / 账本 / rework-log
 */
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const flag = (n, d) => {
  for (let i = 0; i < argv.length; i++) if (argv[i] === `--${n}`) return argv[i + 1] ?? d;
  return d;
};
const days = Number(flag('days', '3')) || 3;
const stateRoot = flag('stateRoot', 'A:\\dsh-home\\blackhole');
const ledger = 'A:\\tongwen\\logs\\账本\\data\\usage-events.jsonl';
const cutoff = Date.now() - days * 86400000;
const readJsonl = (file) => {
  if (!fs.existsSync(file)) return [];
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* 坏行跳过 */
    }
  }
  return out;
};
const mb = (n) => `${(n / 1048576).toFixed(2)} MB`;

console.log(`观察窗口：最近 ${days} 天`);
// 1) 去重
const dedup = readJsonl(path.join(stateRoot, 'state', 'dedup-samples.jsonl')).filter((r) => Number(r.ts) >= cutoff);
const dedupHits = dedup.filter((r) => r.removed > 0);
console.log(
  `去重：帧 ${dedup.length} / 命中 ${dedupHits.length} / 剪 ${dedupHits.reduce((s, r) => s + r.removed, 0)} 块 / 省 ${mb(dedupHits.reduce((s, r) => s + r.charsSaved, 0))}`
);
// 2) 淡化 + 剪枝（事件）
const folded = readJsonl(path.join(stateRoot, 'events.jsonl')).filter(
  (e) => e.type === 'compact.archived' && Date.parse(e.ts) >= cutoff
);
let fadedBlocks = 0;
let fadedChars = 0;
let prunedBlocks = 0;
for (const e of folded) {
  const p = e.payload ?? {};
  fadedBlocks += Number(p.faded?.blocks ?? (typeof p.faded === 'number' ? p.faded : 0)) || 0;
  fadedChars += Number(p.faded?.charsSaved ?? p.charsSaved ?? 0) || 0;
  prunedBlocks += Number(p.pruned?.blocks ?? 0) || 0;
}
console.log(`折叠：${folded.length} 次 / 淡化 ${fadedBlocks} 块省 ${mb(fadedChars)} / 剪枝 ${prunedBlocks} 块`);
// 3) layout 实验
const expFile = path.join(stateRoot, 'state', 'layout-experiment.jsonl');
if (fs.existsSync(expFile)) {
  const rows = readJsonl(expFile);
  const folds = rows.filter((r) => r.type === 'fold').length;
  const done = rows.find((r) => r.type === 'finish');
  console.log(`layout：fold ${folds}${done ? ` / 已结束（${done.reason}，${done.folds} 次）` : ' / 进行中'}`);
} else {
  console.log('layout：还没有折叠样本');
}
// 4) 缓存（按会话最近 20 次）
const usage = readJsonl(ledger);
const bySession = new Map();
for (const r of usage) {
  if (!r.sid) continue;
  const list = bySession.get(r.sid) ?? [];
  list.push(r);
  bySession.set(r.sid, list);
}
const cacheRows = [];
for (const [sid, rows] of bySession) {
  const last = rows.slice(-20);
  let input = 0;
  let cache = 0;
  for (const r of last) {
    input += Number(r.input ?? 0);
    cache += Number(r.cacheRead ?? 0);
  }
  cacheRows.push({ sid, ratio: cache / Math.max(1, input + cache), calls: last.length });
}
cacheRows.sort((a, b) => b.ratio - a.ratio);
console.log('缓存（最近 20 次）：');
for (const c of cacheRows.slice(0, 6)) console.log(`  ${c.sid.slice(0, 24)}  ${(c.ratio * 100).toFixed(1)}%  (${c.calls} 次)`);
// 5) 重做记录
const rework = readJsonl(path.join(stateRoot, 'state', 'rework-log.jsonl')).filter((r) => Number(r.ts) >= cutoff);
console.log(`重做记录：${rework.length} 条`);
