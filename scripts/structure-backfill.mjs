#!/usr/bin/env node
/**
 * 回填 structure（2026-12-01）：早期回填的 722 张 v2 卡没有 structure 字段。
 * 这里按卡里的 src 找到归档原文，用与生成端同一套 collectPaths 抽路径补回去。
 *
 * 用法：
 *   node scripts/structure-backfill.mjs --dry-run   # 只统计，不写
 *   node scripts/structure-backfill.mjs             # 备份后写 index.v2.jsonl
 *
 * 安全：
 *   - 只认 index.v2.jsonl；写前备份为 index.v2.jsonl.bak-structure-<时间>
 *   - 只补空 structure 的卡，已有结构的不动
 *   - 原文缺失/抽不到路径的卡保持空，并计数
 */
import fs from 'node:fs';
import path from 'node:path';
import { collectPaths } from '../src/modules/cards/index.js';

const ARCHIVE_ROOT = 'A:\\tongwen\\self\\context';
const INDEX = path.join(ARCHIVE_ROOT, 'index.v2.jsonl');

const argv = process.argv.slice(2);
const DRY = argv.includes('--dry-run');

function parseArchive(text) {
  const events = [];
  const body = text.replace(/^---[\s\S]*?\n---\n/, '');
  const re = /^## \[(\d+)\] ([^\r\n]+)\r?\n([\s\S]*?)(?=^## \[|\z)/gm;
  for (const m of body.matchAll(re)) {
    events.push({
      seq: Number(m[1]),
      type: m[2].trim(),
      data: { message: { content: [{ type: 'text', text: m[3] }] } },
    });
  }
  return events;
}

const lines = fs.readFileSync(INDEX, 'utf8').split('\n').filter((l) => l.trim());
let filled = 0;
let noPaths = 0;
let missing = 0;
let already = 0;
const samples = [];

const out = lines.map((line) => {
  let card;
  try {
    card = JSON.parse(line);
  } catch {
    return line;
  }
  if (Array.isArray(card.structure) && card.structure.length > 0) {
    already += 1;
    return line;
  }
  if (!card.src || !fs.existsSync(card.src)) {
    missing += 1;
    return line;
  }
  let events;
  try {
    events = parseArchive(fs.readFileSync(card.src, 'utf8'));
  } catch {
    missing += 1;
    return line;
  }
  // 与生成端一致：每张卡最多 6 条路径，避免把整份工具输出里的路径全塞进去
  const rank = (p) => {
    const low = p.toLowerCase();
    let score = 0;
    if (/\.(js|mjs|cjs|ts|tsx|jsx)$/.test(low)) score += 5;
    else if (/\.(json|jsonl|yml|yaml|md)$/.test(low)) score += 3;
    if (low.startsWith('a:\\dsh-plugins')) score += 3;
    if (low.startsWith('a:\\tongwen')) score += 2;
    if (/\.(jpg|jpeg|png|gif|webp|mp4|log|tmp|bak)$/.test(low)) score -= 6;
    if (/(frames|scratch|trash|temp)/.test(low)) score -= 3;
    return score;
  };
  const paths = collectPaths(events)
    .map((p, i) => ({ p, i, s: rank(p) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, 6)
    .map((x) => x.p);
  if (!paths.length) {
    noPaths += 1;
    return line;
  }
  card.structure = paths;
  filled += 1;
  if (samples.length < 5) samples.push({ cardId: card.cardId, title: card.title, paths: paths.length, first: paths[0] });
  return JSON.stringify(card);
});

console.log(`卡总数 ${lines.length}`);
console.log(`已有 structure ${already}`);
console.log(`本次补上 ${filled}`);
console.log(`抽不到路径 ${noPaths}`);
console.log(`原文缺失/读不了 ${missing}`);
console.log('样例:');
for (const s of samples) console.log(`  ${s.cardId} ${s.title.slice(0, 30)} → ${s.paths} 条，例 ${s.first}`);

if (DRY) {
  console.log('\n--dry-run：没有写盘');
} else {
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
  fs.copyFileSync(INDEX, `${INDEX}.bak-structure-${stamp}`);
  const tmp = `${INDEX}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, out.join('\n') + '\n', 'utf8');
  fs.renameSync(tmp, INDEX);
  console.log(`\n已写回 ${INDEX}（备份 .bak-structure-${stamp}）`);
}


