#!/usr/bin/env node
/**
 * 剪枝参数离线实验（2026-12-02）：拿历史归档当样本，量「放宽限制器能多剪多少」。
 *
 * 用法：
 *   node scripts/prune-experiment.mjs            # 默认扫 <archiveRoot>/session-* 下的 .md
 *   node scripts/prune-experiment.mjs --root A:\tongwen\self\context --limit 200
 *
 * 口径：
 *   - 每个归档文件 = 一次折叠的区间（归档内容就是折叠时的原文）
 *   - 只统计 tool/result；第一份保留，最后 keepRecentRatio 不剪
 *   - 近似重复 = 正则化后把数字换成 # 再比（和 dedup.analyze 的口径一致）
 *   - 输出每档的：有剪的折数 / 块数 / 省字符 / 占总字符比例
 */
import fs from 'node:fs';
import path from 'node:path';
import { planDuplicatePrune } from '../src/modules/fold/index.js';

const argv = process.argv.slice(2);
const flag = (name, dflt) => {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === `--${name}`) return argv[i + 1] ?? dflt;
    if (argv[i].startsWith(`--${name}=`)) return argv[i].slice(name.length + 3);
  }
  return dflt;
};
const ROOT = flag('root', 'A:\\tongwen\\self\\context');
const LIMIT = Number(flag('limit', '0')) || Infinity;

function listArchives() {
  const out = [];
  for (const entry of fs.readdirSync(ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('session-')) continue;
    const dir = path.join(ROOT, entry.name);
    for (const date of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!date.isDirectory()) continue;
      for (const file of fs.readdirSync(path.join(dir, date.name), { withFileTypes: true })) {
        if (file.isFile() && file.name.endsWith('.md')) out.push(path.join(dir, date.name, file.name));
      }
    }
  }
  return out.sort();
}

function parseArchive(text) {
  const body = text.replace(/^---[\s\S]*?\n---\n/, '');
  const events = [];
  const re = /^## \[(\d+)\] ([^\r\n]+)\r?\n([\s\S]*?)(?=^## \[|\z)/gm;
  for (const m of body.matchAll(re)) {
    const seq = Number(m[1]);
    const type = m[2].trim();
    const content = m[3];
    events.push({ seq, type, data: { message: { content: [{ type: 'text', text: content }] } } });
  }
  return events;
}

// 近似重复版剪枝（和 planDuplicatePrune 同限制，只把指纹换成「数字→#」）
function planNear({ events, minChars, maxBlocks = 16, maxRatio = 0.35, keepRecentRatio = 0.2 }) {
  const keepFrom = Math.floor(events.length * (1 - keepRecentRatio));
  const byKey = new Map();
  const cuts = [];
  let intervalChars = 0;
  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    const raw = String(event.data?.message?.content?.[0]?.text ?? '');
    const chars = raw.length;
    intervalChars += chars;
    if (event.type !== 'tool/result') continue;
    if (chars < minChars) continue;
    const key = raw
      .replace(/\r/g, '')
      .replace(/[0-9a-f]{8,}/gi, '#id')
      .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z?/g, '#ts')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\d+/g, '#');
    const first = byKey.get(key);
    if (!first) {
      byKey.set(key, { seq: event.seq, chars });
      continue;
    }
    if (i >= keepFrom) continue;
    cuts.push({ seq: event.seq, keepSeq: first.seq, chars });
  }
  const limited = cuts.slice(0, maxBlocks);
  const budget = intervalChars * maxRatio;
  const out = [];
  let savedChars = 0;
  for (const cut of limited) {
    if (savedChars + cut.chars > budget) break;
    out.push(cut);
    savedChars += cut.chars;
  }
  return { cuts: out, savedChars, intervalChars };
}

const files = listArchives().slice(0, LIMIT);
const configs = [
  { name: '现行：完全重复 ≥2000', kind: 'exact', minChars: 2000 },
  { name: '放宽A：完全重复 ≥1000', kind: 'exact', minChars: 1000 },
  { name: '放宽B：完全重复 ≥800', kind: 'exact', minChars: 800 },
  { name: '近似C：数字归并 ≥1000', kind: 'near', minChars: 1000 },
];
const stats = Object.fromEntries(configs.map((c) => [c.name, { folds: 0, blocks: 0, chars: 0 }]));
let totalFiles = 0;
let totalChars = 0;
let totalToolChars = 0;
let totalToolBlocks = 0;
const started = Date.now();

for (const file of files) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  const events = parseArchive(text);
  if (!events.length) continue;
  totalFiles += 1;
  for (const c of configs) {
    const plan = c.kind === 'exact'
      ? planDuplicatePrune({ events, minChars: c.minChars })
      : planNear({ events, minChars: c.minChars });
    totalChars = Math.max(totalChars, 0);
    if (plan.cuts.length) {
      stats[c.name].folds += 1;
      stats[c.name].blocks += plan.cuts.length;
      stats[c.name].chars += plan.savedChars;
    }
  }
  for (const e of events) {
    const raw = String(e.data?.message?.content?.[0]?.text ?? '');
    totalChars += raw.length;
    if (e.type === 'tool/result') {
      totalToolChars += raw.length;
      totalToolBlocks += 1;
    }
  }
}

const ms = Date.now() - started;
console.log(`归档文件 ${totalFiles} 个，正文 ${(totalChars / 1e6).toFixed(1)}M 字符（tool/result ${totalToolBlocks} 块 / ${(totalToolChars / 1e6).toFixed(1)}M）`);
console.log('');
for (const c of configs) {
  const s = stats[c.name];
  const pct = totalChars ? ((s.chars / totalChars) * 100).toFixed(2) : '0';
  const perFold = s.folds ? Math.round(s.chars / s.folds) : 0;
  console.log(`${c.name.padEnd(22)} 有剪 ${String(s.folds).padStart(3)} 折 / ${String(s.blocks).padStart(3)} 块 / 省 ${String(s.chars).padStart(7)} 字符（占总正文 ${pct}%，有剪时均 ${perFold}）`);
}
console.log(`\n耗时 ${ms}ms`);
