#!/usr/bin/env node
/**
 * 跨时空探针题库工具（书同文发、黑洞判分）
 *
 *   node scripts/probe-bank.mjs --emit  r1 --space 中枢          # 出题文案（发这个）
 *   node scripts/probe-bank.mjs --grade r1 --space 中枢 --answers "答1|答2|答3"
 *   node scripts/probe-bank.mjs --list r1                       # 本轮的时空清单
 *
 * 题库：A:\tongwen\logs\视界实验\探针题库\<round>.jsonl
 * 判分落盘：A:\tongwen\logs\视界实验\探针记录.md（备注列写「时空 + 轮次」）
 */
import fs from 'node:fs';
import path from 'node:path';

const BANK_DIR = 'A:\\tongwen\\logs\\视界实验\\探针题库';
const RECORD = 'A:\\tongwen\\logs\\视界实验\\探针记录.md';
const SUFFIX = '先凭记得的答、别翻文件，答不出就说不知道。答完回黑洞。';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith('--')) continue;
    const key = k.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) { out[key] = next; i++; } else out[key] = true;
  }
  return out;
}

function loadBank(round) {
  const file = path.join(BANK_DIR, round + '.jsonl');
  if (!fs.existsSync(file)) throw new Error('题库不存在：' + file);
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

function normalize(s) {
  return String(s ?? '').toLowerCase().replace(/[，,。．.\s]/g, '').replace(/％/g, '%');
}
function numbersIn(s) {
  return (String(s ?? '').match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
}
function check(item, answer) {
  const raw = String(answer ?? '');
  const norm = normalize(raw);
  if (!norm) return { ok: false, why: '空答案' };
  const wantNums = numbersIn(item.answer);
  // 答案带数字：只要命中最关键的一个数就算对（陷阱题看是否指出「不是/已变」）
  if (wantNums.length && item.type !== 'text') {
    const got = numbersIn(raw);
    const hit = wantNums.some((w) => got.some((g) => Math.abs(g - w) <= Math.max(Math.abs(w) * 0.05, 0.5)));
    // 陷阱题：答对新值就算对；答对旧值自然命中不了 answer，会被判错。
    if (hit) return { ok: true, why: '' };
  }
  // 文本：按二元组重合率判，避免「说法不同」被误判成糊涂
  const want = normalize(item.answer.split(/[（(]/)[0]);
  if (norm.includes(want) || want.includes(norm)) return { ok: true, why: '' };
  const bigrams = (str) => { const out = new Set(); for (let i = 0; i < str.length - 1; i++) out.add(str.slice(i, i + 2)); return out; };
  const a = bigrams(norm), b = bigrams(want);
  let inter = 0;
  for (const g of a) if (b.has(g)) inter++;
  const dice = (2 * inter) / Math.max(1, a.size + b.size);
  if (dice >= 0.55) return { ok: true, why: `（字面重合 ${(dice * 100).toFixed(0)}%）` };
  return { ok: false, why: `期望「${item.answer}」，字面重合只有 ${(dice * 100).toFixed(0)}%` };
}

function stamp() {
  return new Date(Date.now() + 8 * 3600e3).toISOString().replace('T', ' ').slice(0, 16);
}
function currentRatio() {
  try {
    const lines = fs.readFileSync('A:\\dsh-plugins\\dsh-blackhole\\trace.log', 'utf8').trim().split('\n').slice(-4000);
    for (let i = lines.length - 1; i >= 0; i--) {
      const m = lines[i].match(/dailyHorizon\s+(\d{4}-\d{2}-\d{2})\s*→\s*([\d.]+)/);
      if (m) return m[2];
    }
  } catch {}
  return '—';
}

const args = parseArgs(process.argv.slice(2));
const round = args.round || args.emit || args.grade || args.list;
if (!round) { console.log('用法：--emit r1 --space 中枢 / --grade r1 --space 中枢 --answers "a|b|c" / --list r1'); process.exit(0); }
const bank = loadBank(round);
const spaces = [...new Set(bank.map((b) => b.space))];

if (args.list) {
  for (const s of spaces) console.log(s, '→', bank.filter((b) => b.space === s).length, '题');
  process.exit(0);
}

const space = args.space;
if (!space || !spaces.includes(space)) {
  console.log('时空名对不上。本轮有：' + spaces.join(' / '));
  process.exit(2);
}
const items = bank.filter((b) => b.space === space);

if (args.emit) {
  console.log(`【视界探针 ${round} · ${space}】\n`);
  items.forEach((it, i) => console.log(`${i + 1}. ${it.question}`));
  console.log(`\n${SUFFIX}`);
  process.exit(0);
}

if (args.grade) {
  const answers = String(args.answers ?? '').split('|').map((s) => s.trim());
  const results = items.map((it, i) => ({ q: it.question, expect: it.answer, got: answers[i] ?? '', ...check(it, answers[i]) }));
  results.forEach((r, i) => console.log(`${r.ok ? '✓' : '✗'} 第${i + 1}题 ${r.q}\n    期望 ${r.expect}｜答 ${r.got || '（空）'}${r.ok ? '' : '｜' + r.why}`));
  const score = results.filter((r) => r.ok).length;
  console.log(`\n${space} · ${round} 得分 ${score}/${results.length}`);
  const cell = (r) => (r.ok ? '✓' : `✗（${String(r.got || '空').slice(0, 16)}）`);
  fs.mkdirSync(path.dirname(RECORD), { recursive: true });
  fs.appendFileSync(RECORD, `| ${stamp()} | ${currentRatio()} | ${cell(results[0])} | ${cell(results[1])} | ${cell(results[2])} | ${score}/${results.length} | — | ${space} · ${round} |\n`);
  console.log('已写入 ' + RECORD);
  process.exit(0);
}


