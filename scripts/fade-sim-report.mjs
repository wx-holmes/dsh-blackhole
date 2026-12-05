#!/usr/bin/env node
/**
 * 淡化参数离线对比（只读）：几档参数下省多少、中段有没有误伤决策/接口。
 *
 * 用法：node scripts/fade-sim-report.mjs [--days 3]
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArchive, simulateFade } from '../src/modules/salience/index.js';

const argv = process.argv.slice(2);
const days = Number((() => { const i = argv.indexOf('--days'); return i >= 0 ? argv[i + 1] : '3'; })()) || 3;
const root = 'A:\\tongwen\\self\\context';
const cutoff = Date.now() - days * 86400000;
const files = [];
const walk = (dir) => {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'billion-context' && e.name !== 'retired') walk(full); }
    else if (e.name.endsWith('.md') && fs.statSync(full).mtimeMs >= cutoff) files.push(full);
  }
};
walk(root);

const configs = [
  { label: '现状 4096/2048/512', thresholdChars: 4096, headChars: 2048, tailChars: 512 },
  { label: '保守 8192/4096/1024', thresholdChars: 8192, headChars: 4096, tailChars: 1024 },
  { label: '更狠 2048/1024/256', thresholdChars: 2048, headChars: 1024, tailChars: 256 },
];
const rows = configs.map((c) => ({ ...c, blocks: 0, before: 0, faded: 0, saved: 0, risk: 0, examples: [] }));
for (const file of files) {
  let md = '';
  try { md = fs.readFileSync(file, 'utf8'); } catch { continue; }
  const blocks = parseArchive(md);
  for (const row of rows) {
    const r = simulateFade(blocks, row);
    row.blocks += r.blocks;
    row.before += r.beforeChars;
    row.faded += r.fadedBlocks;
    row.saved += r.savedChars;
    row.risk += r.riskHits;
    if (row.examples.length < 3) row.examples.push(...r.riskExamples.slice(0, 2));
  }
}
const mb = (n) => `${(n / 1048576).toFixed(2)} MB`;
console.log(`归档 ${files.length} 个 / 最近 ${days} 天`);
for (const row of rows) {
  console.log(`${row.label}: 剪 ${row.faded} 块 / 省 ${mb(row.saved)}（占工具输出 ${(row.saved / Math.max(1, row.before) * 100).toFixed(1)}%）；中段含决策/接口 ${row.risk} 次`);
}
