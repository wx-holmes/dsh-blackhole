#!/usr/bin/env node
/**
 * 焚化样本观察报告（2026-12-04）：看 dry-run 攒了多少样本、候选稳不稳、离「开闸」还差什么。
 *
 * 用法：
 *   node scripts/cremate-report.mjs             # 最近 7 天
 *   node scripts/cremate-report.mjs --days 3
 *
 * 数据源：
 *   <stateRoot>/state/cremate-samples.jsonl  每轮 dry-run 一行（cremateSurface 写的）
 *   <stateRoot>/state/rework-log.jsonl       返工记录（rework-note 写的）
 *
 * 开闸门槛（2026-12-04 主人定：稳定优先，不为「可能」冒险）：
 *   1) 观察 ≥ 7 天
 *   2) 样本 ≥ 200 帧
 *   3) 有候选的帧占比稳定（给出数值，人工判断）
 *   4) 返工记录里没有因为焚化重做的
 * 满足前两条 + 后两条人工确认，才建议把 dryRun 改 false（且先只开 dup）。
 */
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const flag = (n, d) => {
  for (let i = 0; i < argv.length; i++) if (argv[i] === `--${n}`) return argv[i + 1] ?? d;
  return d;
};
const STATE_ROOT = flag('stateRoot', 'A:\\dsh-home\\blackhole');
const DAYS = Math.max(1, Number(flag('days', '7')) || 7);
const since = Date.now() - DAYS * 86400000;

const samplesFile = path.join(STATE_ROOT, 'state', 'cremate-samples.jsonl');
const rows = [];
if (fs.existsSync(samplesFile)) {
  for (const line of fs.readFileSync(samplesFile, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (Number(r.at) >= since) rows.push(r);
    } catch {
      /* 坏行跳过 */
    }
  }
}

const byDay = new Map();
let frames = 0;
let withAny = 0;
let candidates = 0;
let bytes = 0;
const byProof = {};
for (const r of rows) {
  frames += 1;
  if ((r.candidates ?? 0) > 0) withAny += 1;
  candidates += r.candidates ?? 0;
  bytes += r.bytes ?? 0;
  for (const [k, v] of Object.entries(r.byProof ?? {})) byProof[k] = (byProof[k] ?? 0) + v;
  const day = String(r.ts).slice(0, 10);
  const d = byDay.get(day) ?? { frames: 0, withAny: 0, candidates: 0, bytes: 0 };
  d.frames += 1;
  if ((r.candidates ?? 0) > 0) d.withAny += 1;
  d.candidates += r.candidates ?? 0;
  d.bytes += r.bytes ?? 0;
  byDay.set(day, d);
}

console.log(`最近 ${DAYS} 天：样本 ${frames} 帧，有候选 ${withAny} 帧（${frames ? ((withAny / frames) * 100).toFixed(1) : 0}%）`);
console.log(`候选合计 ${candidates} 条 / ${(bytes / 1e6).toFixed(3)}M 字节`);
if (Object.keys(byProof).length) {
  console.log('按证明：' + Object.entries(byProof).map(([k, v]) => `${k}=${v}`).join('  '));
}
for (const [day, d] of [...byDay].sort()) {
  console.log(`  ${day}  帧 ${String(d.frames).padStart(4)} · 有候选 ${String(d.withAny).padStart(4)} · 候选 ${String(d.candidates).padStart(5)} · ${(d.bytes / 1e3).toFixed(1)}KB`);
}
if (!rows.length) console.log('（还没有样本：dry-run 会在每个请求的 compactIfNeeded 里记一行）');

const reworkFile = path.join(STATE_ROOT, 'state', 'rework-log.jsonl');
let rework = 0;
if (fs.existsSync(reworkFile)) {
  for (const line of fs.readFileSync(reworkFile, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (Date.parse(r.ts) >= since && /焚化|cremate/i.test(String(r.note ?? ''))) rework += 1;
    } catch {
      /* 坏行跳过 */
    }
  }
}

const gate = [
  ['观察 ≥ 7 天', byDay.size >= 7, `${byDay.size} 天`],
  ['样本 ≥ 200 帧', frames >= 200, `${frames} 帧`],
  ['有候选占比（人工判断稳定性）', frames > 0 && withAny / frames >= 0.05, `${frames ? ((withAny / frames) * 100).toFixed(1) : 0}%`],
  ['没有因焚化返工', rework === 0, `${rework} 条`],
];
console.log('\n开闸门槛：');
for (const [name, ok, detail] of gate) console.log(`  ${ok ? '✅' : '⬜'} ${name}  — ${detail}`);
console.log('\n（只开 dup 的预期收益：按上面 dup 字节数估；重读/过期读默认不动）');
