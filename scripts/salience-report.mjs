#!/usr/bin/env node
/**
 * 存在感报告（只读）：把归档事件分成 S0-S3，看噪声占多少、能减多少。
 *
 * 用法：
 *   node scripts/salience-report.mjs                    # 最近 3 天归档
 *   node scripts/salience-report.mjs --days 7 --session <前缀>
 *   node scripts/salience-report.mjs --file <归档.md>
 */
import fs from 'node:fs';
import path from 'node:path';
import { analyzeSalience, parseArchive } from '../src/modules/salience/index.js';

const argv = process.argv.slice(2);
const flag = (n, d) => {
  for (let i = 0; i < argv.length; i++) if (argv[i] === `--${n}`) return argv[i + 1] ?? d;
  return d;
};
const root = flag('root', 'A:\\tongwen\\self\\context');
const days = Number(flag('days', '3')) || 3;
const sessionPrefix = String(flag('session', '') ?? '');
const single = flag('file', '');
const cutoff = Date.now() - days * 86400000;
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;

const files = [];
const walk = (dir) => {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'billion-context' || entry.name === 'retired') continue;
      walk(full);
    } else if (entry.name.endsWith('.md')) {
      if (sessionPrefix && !full.includes(sessionPrefix)) continue;
      const stat = fs.statSync(full);
      if (stat.mtimeMs >= cutoff) files.push(full);
    }
  }
};
if (single) files.push(single);
else walk(root);

const total = { S0: 0, S1: 0, S2: 0, S3: 0 };
let totalChars = 0;
let blocks = 0;
const byDay = new Map();
const noisiest = [];
for (const file of files) {
  let md = '';
  try {
    md = fs.readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  const stats = analyzeSalience(parseArchive(md));
  blocks += stats.blocks;
  totalChars += stats.totalChars;
  for (const tier of Object.keys(total)) total[tier] += stats.chars[tier];
  const day = path.basename(path.dirname(file));
  const d = byDay.get(day) ?? { blocks: 0, chars: 0, noise: 0 };
  d.blocks += stats.blocks;
  d.chars += stats.totalChars;
  d.noise += stats.chars.S3;
  byDay.set(day, d);
  noisiest.push({ file, noiseShare: stats.noiseShare, noiseChars: stats.chars.S3, blocks: stats.blocks });
}

const share = (n) => (totalChars ? `${((n / totalChars) * 100).toFixed(1)}%` : '0%');
console.log(`归档 ${files.length} 个 / ${blocks} 条事件 / ${kb(totalChars)}（最近 ${days} 天）`);
console.log(`S0 约束/原话 ${kb(total.S0)} ${share(total.S0)}`);
console.log(`S1 决策/接口 ${kb(total.S1)} ${share(total.S1)}`);
console.log(`S2 背景      ${kb(total.S2)} ${share(total.S2)}`);
console.log(`S3 噪声      ${kb(total.S3)} ${share(total.S3)}  ← 可减`);
console.log('');
const top = noisiest.sort((a, b) => b.noiseChars - a.noiseChars).slice(0, 5);
for (const item of top) {
  console.log(`  ${item.file.replace(root + path.sep, '')}  噪声 ${kb(item.noiseChars)} / ${item.blocks} 条`);
}
