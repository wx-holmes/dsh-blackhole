#!/usr/bin/env node
/**
 * 索引卡检索（离线、零依赖）：在 index.v2.jsonl（没有就用 index.jsonl）里找折叠段。
 *
 * 两段式：
 *   1. 卡片层：标题/标签/摘要/决策 加权计分，多词时先看「覆盖了几个词」
 *   2. 原文层：卡片不够时，用 rg 在归档原文里做「所有词都出现」的交集扫描，命中再映射回卡片
 *
 * 用法：
 *   node cards-search.mjs "bili 卸载"
 *   node cards-search.mjs "折叠 阈值" --limit 5
 *   node cards-search.mjs "多模态" --all --full
 *   node cards-search.mjs "书同文 封装" --json
 *
 * 输出：cardId / 日期 / 区间 / 标题 / 摘要片段 / 原文路径；原文直接用 read 读 src 即可。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = 'A:\\tongwen\\self\\context';
const V2 = path.join(ROOT, 'index.v2.jsonl');
const V1 = path.join(ROOT, 'index.jsonl');
const RG = 'A:\\deepseek\\resources\\app.asar.unpacked\\dsh\\node_modules\\@vscode\\ripgrep-win32-x64\\bin\\rg.exe';

const argv = process.argv.slice(2);
const flags = new Set(argv.filter((a) => a.startsWith('--')));
const limitIdx = argv.indexOf('--limit');
const LIMIT = limitIdx >= 0 ? Number(argv[limitIdx + 1]) : 8;
const query = argv
  .filter((a) => !a.startsWith('--') && !(limitIdx >= 0 && argv.indexOf(a) === limitIdx + 1))
  .join(' ')
  .trim();

if (!query) {
  console.error('用法: node cards-search.mjs "关键词" [--limit 8] [--all] [--full] [--json]');
  process.exit(2);
}

const file = fs.existsSync(V2) ? V2 : V1;
const cards = [];
for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
  if (!line.trim()) continue;
  try {
    cards.push(JSON.parse(line));
  } catch {
    // 坏行跳过
  }
}

/** 查询词：空白分；中文词再补二元组。 */
function termsOf(text) {
  const raw = String(text ?? '')
    .toLowerCase()
    .split(/[\s,，。；;:：、/\\|()（）\[\]【】"'`]+/)
    .filter((t) => t.length >= 2);
  const out = new Set(raw);
  for (const t of raw) {
    if (/[\u4e00-\u9fff]/.test(t) && t.length >= 4) {
      for (let i = 0; i + 2 <= t.length; i++) out.add(t.slice(i, i + 2));
    }
  }
  return [...out];
}

const terms = termsOf(query);
const qFlat = query.toLowerCase();

function cardText(card) {
  return {
    title: String(card.title ?? '').toLowerCase(),
    summary: String(card.summary ?? '').toLowerCase(),
    rationale: String(card.rationale ?? '').toLowerCase(),
    tags: (card.tags ?? []).map((x) => String(x).toLowerCase()).join(' '),
    src: String(card.src ?? '').toLowerCase(),
  };
}

function scoreCard(card) {
  const f = cardText(card);
  let score = 0;
  const hit = [];
  for (const tok of terms) {
    let local = 0;
    if (f.title.includes(tok)) local += 6;
    if (f.tags.includes(tok)) local += 4;
    if (f.rationale.includes(tok)) local += 3;
    if (f.summary.includes(tok)) local += 2;
    if (f.src.includes(tok)) local += 1;
    if (local) {
      score += local;
      hit.push(tok);
    }
  }
  if (f.title.includes(qFlat) || f.summary.includes(qFlat)) score += 8;
  if (score > 0 && card.date) {
    const days = (Date.now() - new Date(`${card.date}T00:00:00+08:00`).getTime()) / 86400000;
    if (days <= 3) score += 2;
    else if (days <= 14) score += 1;
  }
  return { score, hit, coverage: terms.length ? hit.length / terms.length : 0 };
}

/** rg：每个词各取文件列表，求交集（所有词都出现的文件）。 */
function rgFiles(term) {
  const res = spawnSync(RG, ['-l', '-i', '-F', '-e', term, '--glob', '*.md', ROOT], {
    encoding: 'utf8',
    timeout: 20000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (!res.stdout) return [];
  return String(res.stdout).split(/\r?\n/).filter(Boolean).map((f) => f.toLowerCase().replace(/\//g, '\\'));
}

function rgCounts(term) {
  const res = spawnSync(RG, ['-c', '-i', '-F', '-e', term, '--glob', '*.md', ROOT], {
    encoding: 'utf8',
    timeout: 20000,
    maxBuffer: 8 * 1024 * 1024,
  });
  const map = new Map();
  if (!res.stdout) return map;
  for (const line of String(res.stdout).split(/\r?\n/)) {
    const i = line.lastIndexOf(':');
    if (i < 0) continue;
    const f = line.slice(0, i).toLowerCase().replace(/\//g, '\\');
    const n = Number(line.slice(i + 1));
    if (Number.isFinite(n)) map.set(f, n);
  }
  return map;
}

/** rg：每个词各取文件列表求交集；按「最稀有词」在文件里的出现次数排序（越密越相关）。 */
function fullTextCards() {
  if (!fs.existsSync(RG) || !terms.length) return [];
  const sets = terms.map((term) => ({ term, files: rgFiles(term) }));
  if (sets.some((s) => !s.files.length)) return [];
  const rarest = [...sets].sort((a, b) => a.files.length - b.files.length)[0];
  const common = sets[0].files.filter((f) => sets.every((s) => s.files.includes(f)));
  const counts = rgCounts(rarest.term);
  const bySrc = new Map(cards.map((c) => [String(c.src).toLowerCase().replace(/\//g, '\\'), c]));
  const out = [];
  for (const f of common) {
    const card = bySrc.get(f);
    if (card) out.push({ card, density: counts.get(f) ?? 1 });
  }
  out.sort((a, b) => b.density - a.density);
  return out.map((x) => x.card);
}

const pool = cards.filter((c) => flags.has('--all') || c.tier !== 'noise');
let ranked = pool
  .map((card) => ({ card, ...scoreCard(card) }))
  .filter((r) => r.score > 0)
  .sort((a, b) => b.coverage - a.coverage || b.score - a.score);

// 多词查询：只要覆盖不全，就说明卡片摘要没承载住，改用原文交集补
if (terms.length > 1) {
  const strongCoverage = ranked.filter((r) => r.coverage >= 0.75).length;
  if (flags.has('--full') || strongCoverage < Math.min(LIMIT, 3)) {
    const fromText = fullTextCards().map((card) => ({ card, score: 6, hit: ['原文交集'], coverage: 1 }));
    const seen = new Set(fromText.map((r) => r.card.cardId));
    ranked = [...fromText, ...ranked.filter((r) => !seen.has(r.card.cardId))];
  }
}

ranked = ranked.slice(0, LIMIT);

if (flags.has('--json')) {
  console.log(JSON.stringify({ ok: true, index: file, query, terms, count: ranked.length, hits: ranked }, null, 2));
  process.exit(0);
}

console.log(`索引：${path.basename(file)}  查询：「${query}」  词：${terms.join('/')}  命中 ${ranked.length} 条\n`);
for (const { card, score, hit } of ranked) {
  const summary = String(card.summary ?? '').replace(/\s+/g, ' ').slice(0, 220);
  console.log(`[${score}] ${card.date}  ${card.title}`);
  console.log(`     区间 ${card.range?.[0]}-${card.range?.[1]}  ${card.cardId}  命中: ${hit.slice(0, 6).join(',')}`);
  console.log(`     ${summary}${summary.length >= 220 ? '…' : ''}`);
  console.log(`     原文 ${card.src}`);
  console.log('');
}
if (!ranked.length) {
  console.log('没命中。换更短的关键词，或者加 --all 把快照段也搜进来。');
}


