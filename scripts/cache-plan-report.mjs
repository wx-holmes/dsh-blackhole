#!/usr/bin/env node
/**
 * 命中顾问报告（只读）：剪枝顺序/摘要位置对「公共前缀」的影响。
 *
 * 用法：node scripts/cache-plan-report.mjs [--file 归档.md] [--session 前缀]
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { compareCutOrder, compareFoldStarts } from '../src/modules/cache/index.js';
import { parseArchive } from '../src/modules/salience/index.js';

const argv = process.argv.slice(2);
const flag = (n, d) => {
  for (let i = 0; i < argv.length; i++) if (argv[i] === `--${n}`) return argv[i + 1] ?? d;
  return d;
};
const root = 'A:\\tongwen\\self\\context';
const sessionPrefix = String(flag('session', '') ?? '');
let file = flag('file', '');

const allFiles = [];
if (!file) {
  const candidates = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('session-')) continue;
    if (sessionPrefix && !entry.name.includes(sessionPrefix)) continue;
    const dir = path.join(root, entry.name);
    for (const date of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!date.isDirectory()) continue;
      for (const f of fs.readdirSync(path.join(dir, date.name), { withFileTypes: true })) {
        if (f.isFile() && f.name.endsWith('.md')) { candidates.push(path.join(dir, date.name, f.name)); allFiles.push(path.join(dir, date.name, f.name)); }
      }
    }
  }
  candidates.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  // 优先挑有重复可剪的归档；都没有就用最新的
  const shaOf = (s) => createHash('sha256').update(String(s).replace(/\s+/g, ' ').trim()).digest('hex');
  const countCuts = (f) => {
    const ev = parseArchive(fs.readFileSync(f, 'utf8')).filter((b) => b.type === 'tool/result' && String(b.text ?? '').length >= 2000);
    const seen = new Set();
    let n = 0;
    for (const e of ev) {
      const k = shaOf(e.text);
      if (seen.has(k)) n += 1;
      else seen.add(k);
    }
    return n;
  };
  file = candidates.find((c) => countCuts(c) > 0) ?? candidates[0];
}
if (!file) {
  console.log('没有归档可分析');
  process.exit(0);
}

const blocks = parseArchive(fs.readFileSync(file, 'utf8'));
const events = blocks
  .filter((b) => b.type === 'tool/result' && String(b.text ?? '').length >= 2000)
  .map((b) => ({ seq: b.seq, text: b.text }));
const norm = (t) => String(t).replace(/\s+/g, ' ').trim();
const sha = (t) => createHash('sha256').update(norm(t)).digest('hex');

const byHash = new Map();
const cuts = [];
for (const e of events) {
  const key = sha(e.text);
  const first = byHash.get(key);
  if (first === undefined) {
    byHash.set(key, e.seq);
    continue;
  }
  cuts.push(e.seq);
  if (cuts.length >= 8) break;
}

console.log(`归档：${file}`);
console.log(`事件：${blocks.length} 条；可剪重复：${cuts.length} 个`);
if (cuts.length) {
  const budget = Math.max(1, Math.min(4, Math.floor(cuts.length / 2)));
  const r = compareCutOrder(events, cuts, budget);
  console.log(`剪枝顺序（公共前缀占比，预算 ${budget} 块）：最早先剪 ${(r.asc.ratio * 100).toFixed(1)}% · 最晚先剪 ${(r.desc.ratio * 100).toFixed(1)}%`);
}
const full = blocks.map((b) => b.text).join('\n');
const early = Math.floor(full.length * 0.3);
const late = Math.floor(full.length * 0.6);
const rows = compareFoldStarts(full, [
  { start: early, end: Math.min(early + 20000, full.length) },
  { start: late, end: Math.min(late + 20000, full.length) },
]);
console.log(`折叠起点（公共前缀占比）：30% 处 ${(rows[0].ratio * 100).toFixed(1)}% · 60% 处 ${(rows[1].ratio * 100).toFixed(1)}%`);
