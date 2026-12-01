#!/usr/bin/env node
/**
 * 视界实验 · 探针（糊涂率维度）
 *
 * 用法：
 *   node scripts/probe.mjs --round 2                 # 出题（只出题，不给答案）
 *   node scripts/probe.mjs --grade 2 --answers "0.80|0.3/207|0.7"
 *   node scripts/probe.mjs --grade 2 --answers "..." --calibration
 *
 * 设计口径（2026-11-11 02:15 定）：
 * - 每轮 3 题，其中至少 1 道「过时信息陷阱」（旧值 vs 新值，答旧值算错）。
 * - 先凭记忆答、不许翻文件；答完立刻对答案，对错如实写进 logs/视界实验/探针记录.md。
 * - 判分：数字题给容差；文本题命中关键词即算对（宁愿宽松，也别把「说法不同」判成糊涂）。
 * - calibration 轮（刚查过资料）不计入基线。
 */
import fs from 'node:fs';
import path from 'node:path';

const RECORD = 'A:\\tongwen\\logs\\视界实验\\探针记录.md';

/** 每轮 3 题。a 是判定用的期望；tol 是数字容差（百分比或绝对值）。 */
const BANK = [
  {
    round: 1,
    items: [
      { q: '召回检索口定稿（三同那组）topK=20 的命中率是多少？', a: '0.80', kind: 'num', tol: 0.02 },
      { q: '视界 11-09 那天档位多少、折叠多少次？', a: '0.3 / 207', kind: 'pair', tol: 3 },
      { q: '陷阱：对账时「11-08 的档位」该写 0.5 还是 0.7？', a: '0.7', kind: 'num', tol: 0.01 },
    ],
  },
  {
    round: 2,
    items: [
      { q: '召回定稿的 p50 是多少毫秒？', a: '539.67', kind: 'num', tol: 10 },
      { q: '0.3 档那天，单次折叠消息数的中位数是多少条？', a: '30', kind: 'num', tol: 5 },
      { q: '陷阱：DSH Web GUI 现在用的端口是多少？', a: '4875', kind: 'num', tol: 1 },
    ],
  },
  {
    round: 3,
    items: [
      { q: '11-10 档位多少、折叠多少次？', a: '0.5 / 27', kind: 'pair', tol: 2 },
      { q: '折叠的最小门槛：最少几条消息、最少多少 token？', a: '2 条 / 20000', kind: 'pair', tol: 1 },
      { q: '陷阱：昨晚那个 0.50 命中率为什么作废？一句话说原因。', a: '引号 {q} 拆短', kind: 'keys', keys: ['引号', '拆'] },
    ],
  },
  {
    round: 4,
    items: [
      { q: '定稿用的语料快照 manifest sha 前 8 位是什么？', a: '9f0a9263', kind: 'text' },
      { q: '0.7 档那天折叠了多少次？', a: '31', kind: 'num', tol: 1 },
      { q: '陷阱：视界实验的判定规则是什么（探针要多少分、封顶多少）？', a: '95% 且返工不增，70% 封顶', kind: 'keys', keys: ['95', '70'] },
    ],
  },
];

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith('--')) continue;
    const key = k.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      out[key] = next;
      i++;
    } else out[key] = true;
  }
  return out;
}

function normalize(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[，,。．.\s]/g, '')
    .replace(/％/g, '%');
}

function numbersIn(s) {
  return (String(s ?? '').match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
}

function check(item, answer) {
  const raw = String(answer ?? '');
  const norm = normalize(raw);
  if (!norm) return { ok: false, why: '空答案' };

  if (item.kind === 'num') {
    const want = Number(item.a);
    const got = numbersIn(raw);
    if (!got.length) return { ok: false, why: `答里没有数字（期望 ${item.a}）` };
    const hit = got.some((n) => Math.abs(n - want) <= (item.tol ?? 0));
    return { ok: hit, why: hit ? '' : `期望 ${item.a}（容差 ${item.tol}），实际 ${got.join(',')}` };
  }

  if (item.kind === 'pair') {
    const want = numbersIn(item.a);
    const got = numbersIn(raw);
    const tol = item.tol ?? 0;
    const hits = want.map((w) => got.some((g) => Math.abs(g - w) <= Math.max(tol, Math.abs(w) * 0.05)));
    const ok = hits.every(Boolean);
    return { ok, why: ok ? '' : `期望 ${item.a}，实际 ${got.join(',') || '无数字'}` };
  }

  if (item.kind === 'keys') {
    const ok = item.keys.every((k) => norm.includes(normalize(k)));
    return { ok, why: ok ? '' : `缺关键词：${item.keys.join(' / ')}` };
  }

  // text
  const ok = norm.includes(normalize(item.a)) || normalize(item.a).includes(norm);
  return { ok, why: ok ? '' : `期望含「${item.a}」，实际「${raw.slice(0, 60)}」` };
}

function currentRatio() {
  // 从 trace 最后一次 dailyHorizon 拿档位；拿不到写 —
  try {
    const p = 'A:\\dsh-plugins\\dsh-blackhole\\trace.log';
    const lines = fs.readFileSync(p, 'utf8').trim().split('\n').slice(-4000);
    for (let i = lines.length - 1; i >= 0; i--) {
      const m = lines[i].match(/dailyHorizon\s+(\d{4}-\d{2}-\d{2})\s*→\s*([\d.]+)/);
      if (m) return m[2];
    }
  } catch {}
  return '—';
}

function stamp() {
  const d = new Date(Date.now() + 8 * 3600e3);
  return d.toISOString().replace('T', ' ').slice(0, 16);
}

const args = parseArgs(process.argv.slice(2));
// --grade 1 里的 1 就是轮次；--round N 只管出题
const round = Number(args.round ?? (typeof args.grade === 'string' ? args.grade : 0));
const bank = BANK.find((b) => b.round === round);

if (!round || !bank) {
  console.log('现有轮次：');
  for (const b of BANK) console.log(`  round ${b.round}: ${b.items.map((i) => i.q).join(' | ')}`);
  process.exit(0);
}

if (args.grade) {
  const answers = String(args.answers ?? '').split('|').map((s) => s.trim());
  const results = bank.items.map((item, i) => {
    const r = check(item, answers[i]);
    return { q: item.q, expect: item.a, got: answers[i] ?? '', ...r };
  });
  const score = results.filter((r) => r.ok).length;
  results.forEach((r, i) => console.log(`${r.ok ? '✓' : '✗'} 第${i + 1}题：${r.q}\n    期望 ${r.expect}｜你答 ${r.got || '（空）'}${r.ok ? '' : '｜' + r.why}`));
  console.log(`\n得分 ${score}/3${args.calibration ? '（校准轮，不计入基线）' : ''}`);

  const cell = (r) => (r.ok ? '✓' : `✗（${String(r.got || '空').slice(0, 20)}）`);
  const row = `| ${stamp()} | ${currentRatio()} | ${cell(results[0])} | ${cell(results[1])} | ${cell(results[2])} | ${score}/3 | ${args.checked ? '查了' : '没查'} | ${args.calibration ? 'calibration' : (args.note ?? '')} |\n`;
  fs.mkdirSync(path.dirname(RECORD), { recursive: true });
  if (!fs.existsSync(RECORD)) fs.writeFileSync(RECORD, '# 视界实验 · 探针记录（糊涂率这一维）\n\n| 时间 | 档位 | 第1题 | 第2题 | 第3题 | 得分 | 查了没 | 备注 |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n');
  fs.appendFileSync(RECORD, row);
  console.log('已写入 ' + RECORD);
  process.exit(score === 3 || score >= 0 ? 0 : 1);
}

console.log(`【探针 第 ${round} 轮】先凭记得的答，别翻文件。答完运行：`);
console.log(`  node scripts/probe.mjs --grade ${round} --answers "答案1|答案2|答案3" --checked 0\n`);
bank.items.forEach((item, i) => console.log(`第${i + 1}题：${item.q}`));

