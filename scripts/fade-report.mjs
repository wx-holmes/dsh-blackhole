#!/usr/bin/env node
/**
 * 淡化观察报告（2026-12-02）：一天里折叠/淡化干了什么、省了多少、有没有返工记录。
 *
 * 用法：
 *   node scripts/fade-report.mjs            # 最近 3 天
 *   node scripts/fade-report.mjs --days 7   # 最近 7 天
 *
 * 数据源：
 *   <stateRoot>/events.jsonl 的 compact.archived（payload.faded / charsSaved / pruned）
 *   <stateRoot>/state/rework-log.jsonl（手动记的「因为看不到内容又重做」案例）
 */
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const flag = (n, d) => {
  for (let i = 0; i < argv.length; i++) if (argv[i] === `--${n}`) return argv[i + 1] ?? d;
  return d;
};
const STATE_ROOT = flag('stateRoot', 'A:\\dsh-home\\blackhole');
const DAYS = Math.max(1, Number(flag('days', '3')) || 3);

const since = Date.now() - DAYS * 86400000;
const byDay = new Map();
const recent = [];
let folds = 0;
let fadedFolds = 0;
let fadedBlocks = 0;
let charsSaved = 0;
let prunedBlocks = 0;

const eventsFile = path.join(STATE_ROOT, 'events.jsonl');
if (fs.existsSync(eventsFile)) {
  for (const line of fs.readFileSync(eventsFile, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.type !== 'compact.archived') continue;
    const t = Date.parse(e.ts);
    if (!Number.isFinite(t) || t < since) continue;
    const p = e.payload ?? {};
    folds += 1;
    const day = String(e.ts).slice(0, 10);
    const row = byDay.get(day) ?? { folds: 0, fadedFolds: 0, blocks: 0, chars: 0, pruned: 0 };
    row.folds += 1;
    const fadedBlocksRow = Number(p.faded?.blocks ?? (typeof p.faded === 'number' ? p.faded : 0)) || 0;
    const fadedCharsRow = Number(p.faded?.charsSaved ?? p.charsSaved ?? 0) || 0;
    if (fadedBlocksRow > 0) {
      row.fadedFolds += 1;
      row.blocks += fadedBlocksRow;
      row.chars += fadedCharsRow;
      fadedFolds += 1;
      fadedBlocks += fadedBlocksRow;
      charsSaved += fadedCharsRow;
      recent.push({ ts: e.ts, session: p.session, range: [p.start, p.end], faded: fadedBlocksRow, chars: fadedCharsRow });
    }
    row.pruned += p.pruned?.blocks ?? 0;
    prunedBlocks += p.pruned?.blocks ?? 0;
    byDay.set(day, row);
  }
}

console.log(`最近 ${DAYS} 天：折叠 ${folds} 次，其中淡化 ${fadedFolds} 次 / ${fadedBlocks} 块 / 省 ${charsSaved.toLocaleString()} 字符；剪枝 ${prunedBlocks} 块`);
for (const [day, r] of [...byDay].sort()) {
  console.log(`  ${day}  折叠 ${String(r.folds).padStart(3)} · 淡化 ${String(r.fadedFolds).padStart(3)} 折 / ${String(r.blocks).padStart(4)} 块 / 省 ${String(r.chars).padStart(8)} 字符 · 剪枝 ${r.pruned} 块`);
}

if (recent.length) {
  console.log('\n最近 5 次淡化：');
  for (const r of recent.slice(-5)) {
    console.log(`  ${r.ts}  ${String(r.session).slice(0, 22)}…  ${r.range[0]}-${r.range[1]}  剪 ${r.faded} 块省 ${r.chars}`);
  }
}

const reworkFile = path.join(STATE_ROOT, 'state', 'rework-log.jsonl');
if (fs.existsSync(reworkFile)) {
  const rows = fs
    .readFileSync(reworkFile, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .filter((r) => Date.parse(r.ts) >= since);
  console.log(`\n返工记录（${DAYS} 天内）：${rows.length} 条`);
  for (const r of rows.slice(-5)) console.log(`  ${r.ts}  ${r.note}`);
} else {
  console.log('\n返工记录：无（还没建 rework-log.jsonl）');
}
