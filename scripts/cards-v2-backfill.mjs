#!/usr/bin/env node
/**
 * 索引卡 v2 回填：把已有的折叠卡片按原文重新生成「能搜、能看」的标题与摘要。
 *
 * v1 的问题：722 张卡里 696 张标题是 "This is an automatically generated c…"
 * ——每段折叠第一条事件是压缩检查点，deriveTitle 取的就是它；摘要也是模板拼接。
 * 结果：原文在、卡在、但搜不动。
 *
 * 做法（不调模型、不花钱）：
 *   1. 读 index.jsonl 每张卡，打开 src 原文（markdown，## [seq] 类型 分节）
 *   2. 有 checkpoint 的段：从 checkpoint 里抽「Primary Request / Files」当承接信息
 *   3. 没有 checkpoint 的段：找真正有内容的用户话；一条都没有的标记 tier=noise
 *   4. 摘要按「承接 / 目标 / 动作 / 结构 / 决策 / 收尾」拼
 *   5. 写 index.v2.jsonl + 索引.v2.md，不动原文件
 *
 * 用法：
 *   node cards-v2-backfill.mjs             # 全量
 *   node cards-v2-backfill.mjs --limit 20  # 先试 20 张
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = 'A:\\tongwen\\self\\context';
const INDEX = path.join(ROOT, 'index.jsonl');
const OUT_JSONL = path.join(ROOT, 'index.v2.jsonl');
const OUT_MD = path.join(ROOT, '索引.v2.md');

const argv = process.argv.slice(2);
const limitArg = argv.indexOf('--limit');
const LIMIT = limitArg >= 0 ? Number(argv[limitArg + 1]) : Infinity;

const NOISE_LINE_RE = /^(You are the root agent|The following information describes your current session|Current working directory|你的名字是|【你是谁】|【共享记忆|【常驻卡|These are memories|Current runtime context|Browser time|This is a scheduled message|This is an automatically generated)/i;
const NOISE_RE =
  /automatically generated checkpoint|<compacted-summary>|Treat the captured context as established|Current runtime context|This snapshot supersedes earlier runtime-context/i;
const SECTION_RE = /^## \[(\d+)\] ([^\r\n]+)\r?\n([\s\S]*?)(?=^## \[|\z)/gm;
const CUE_RE = /因为|所以|原因是|要避免|否则|宁可|而不是|不选|权衡|代价是|决定|改成|不再/;
const PATH_RE = /[A-Za-z]:\\[^\s"'`<>|*?，。；：、（）()\[\]{}]+/g;
const CALL_RE = /\[call ([A-Za-z0-9_-]+)\]/g;
// 这些是环境注入的通用路径，不算「这一段的文件」
const GENERIC_PATH_RE = /^([A-Za-z]:\\deepseek-harness\\|A:\\deepseek\\resources\\app\.asar|A:\\tongwen$|A:\\dsh-home$|A:\\dsh-home\\storages$)/i;

function flat(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

function trimTo(s, n) {
  const t = flat(s);
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

function parseArchive(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const sections = [];
  for (const m of text.matchAll(SECTION_RE)) {
    sections.push({ seq: Number(m[1]), type: m[2].trim(), body: m[3] });
  }
  return sections;
}

function isCheckpoint(body) {
  return /automatically generated checkpoint|<compacted-summary>/i.test(body.slice(0, 2000));
}

function isMachineMsg(line) {
  return /^\[(站台|SCHEDULE|自唤|知会|枢纽|清醒者|系统|闹钟|心跳)/i.test(line) || /^\[[^\]]{1,14}\s\d{1,2}:\d{2}\]/.test(line);
}

function isRuntimeContext(body) {
  const head = body.slice(0, 3000);
  return (
    /Current runtime context|This snapshot supersedes earlier runtime-context/i.test(head) ||
    /【你是谁】|【现在】|【共享记忆|【常驻卡|Current working directory:|Current DSH file policy[:：]|DSH file sandbox|Browser time|scheduled message from the user/.test(head)
  );
}

function linesOf(body) {
  const out = [];
  for (const raw of String(body).split(/\r?\n/)) {
    let line = raw.replace(/^#+\s*/, '').replace(/^[-*>]\s*/, '').replace(/\*\*/g, '').trim();
    if (!line || line.length < 4) continue;
    if (line.startsWith('<') || line.startsWith('```') || line.startsWith('|')) continue;
    if (/^(Primary Request|Key Technical|Files and Code|Standing rules|Verbatim key)/i.test(line)) continue;
    out.push(line);
  }
  return out;
}

/** 从 checkpoint 的 markdown 里取某一节下的 bullet（最多 n 条）。 */
function checkpointBullets(text, heading, max = 4) {
  const start = text.indexOf(heading);
  if (start < 0) return [];
  const rest = text.slice(start + heading.length);
  const next = rest.search(/\n## /);
  const body = next >= 0 ? rest.slice(0, next) : rest;
  return body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('- '))
    .map((l) => l.replace(/^-\s*/, '').trim())
    .filter((l) => l.length > 8 && !l.endsWith(':') && !/^Verbatim/i.test(l))
    .slice(0, max);
}

function collectPaths(text) {
  const set = new Set();
  for (const m of String(text).matchAll(PATH_RE)) {
    const p = m[0].replace(/[),.;:]+$/, '');
    const norm = p.replace(/\\\\/g, '\\');
    if (norm.length < 8 || norm.length > 120) continue;
    if (!norm.includes('\\')) continue;
    if (GENERIC_PATH_RE.test(norm)) continue;
    set.add(norm);
  }
  return [...set];
}

function collectCalls(text) {
  const set = new Set();
  for (const m of String(text).matchAll(CALL_RE)) set.add(m[1]);
  return [...set];
}

function pickTitle(realUser, checkpoint, assists) {
  const candidates = [];
  for (const s of realUser.slice(0, 30)) {
    for (const line of linesOf(s.body)) {
      if (line.length < 6 || line.length > 80) continue;
      if (NOISE_LINE_RE.test(line)) continue;
      if (isMachineMsg(line)) continue;
      candidates.push(line);
    }
  }
  if (candidates.length) {
    candidates.sort((a, b) => {
      const score = (x) => (x.length >= 10 && x.length <= 44 ? 2 : 1);
      return score(b) - score(a);
    });
    return trimTo(candidates[0], 44);
  }
  if (checkpoint) {
    const req = checkpointBullets(checkpoint, '## Primary Request and Intent', 2);
    if (req.length) {
      // 优先中文原话引号里的句子，读起来比英文摘要更像「这一段在干什么」
      const quoted = req.join(' ').match(/「([^」]{6,60})」/);
      return trimTo(quoted ? quoted[1] : req[0], 44);
    }
  }
  if (assists.length) {
    const l = linesOf(assists[0].body)[0];
    if (l) return trimTo(l, 44);
  }
  return '';
}

function buildV2(card, sections) {
  const checkpoint = sections.find((s) => isCheckpoint(s.body))?.body ?? '';
  const realUser = sections.filter(
    (s) => s.type === 'user/message' && !isCheckpoint(s.body) && !isRuntimeContext(s.body)
  );
  const assists = sections.filter(
    (s) => s.type === 'assistant/message' && !isRuntimeContext(s.body) && !isCheckpoint(s.body)
  );
  const contentText = [...realUser, ...assists].map((s) => s.body).join('\n') + '\n' + checkpoint;

  let title = pickTitle(realUser, checkpoint, assists);
  const hasContent = Boolean(title);
  if (!title) title = `${card.sid.replace(/^session-/, '').slice(0, 8)} ${card.range?.[0]}-${card.range?.[1]}`;

  const paths = collectPaths(contentText);
  const calls = collectCalls(contentText);

  const decisions = [];
  for (const s of assists) {
    for (const line of s.body.split(/\r?\n|[。！？!?；;]/)) {
      const t = flat(line.replace(/[`*_#>-]/g, ''));
      if (t.length < 10 || t.length > 160) continue;
      if (!CUE_RE.test(t)) continue;
      const short = trimTo(t, 64);
      if (!decisions.includes(short)) decisions.push(short);
      if (decisions.length >= 2) break;
    }
    if (decisions.length >= 2) break;
  }

  const parts = [];
  if (checkpoint) {
    const req = checkpointBullets(checkpoint, '## Primary Request and Intent', 2).map((x) => trimTo(x, 90));
    if (req.length) parts.push(`承接：${req.join('｜')}`);
  }
  if (realUser.length) {
    const goalLine = (linesOf(realUser[0].body).find((l) => !NOISE_LINE_RE.test(l) && !isMachineMsg(l)) ?? '');
    const goal = trimTo(goalLine, 80);
    if (goal) parts.push(`目标：${goal}`);
  }
  if (calls.length) parts.push(`动作：${calls.slice(0, 8).join(',')}`);
  if (paths.length) parts.push(`结构：${paths.slice(0, 4).join(' ')}`);
  if (decisions.length) parts.push(`决策：${decisions.join('｜')}`);
  const tailLines = assists.length ? linesOf(assists[assists.length - 1].body) : [];
  if (tailLines.length) parts.push(`收尾：${trimTo(tailLines[tailLines.length - 1], 60)}`);

  let summary = parts.length ? parts.join('；') : '无实质内容（运行时注入 / 快照段）';
  if (summary.length > 600) summary = `${summary.slice(0, 600)}…`;

  const seqs = sections.map((s) => s.seq);
  const from = Math.min(...seqs);
  const to = Math.max(...seqs);

  return {
    cardId: card.cardId,
    sid: card.sid,
    title,
    date: card.date,
    range: [from, to],
    events: sections.length || card.events,
    summary,
    rationale: decisions.join('｜'),
    pointer: { session: card.sid, seqFrom: from, seqTo: to, how: 'read src' },
    src: card.src,
    tags: [...new Set([...calls.slice(0, 6), ...paths.slice(0, 4)])],
    heat: 0,
    tier: hasContent ? 'hot' : 'noise',
    supersededBy: null,
    createdAt: card.createdAt,
    upgradedBy: 'cards-v2-backfill',
  };
}

const lines = fs.readFileSync(INDEX, 'utf8').split(/\r?\n/).filter(Boolean);
const cards = [];
for (const line of lines) {
  try {
    cards.push(JSON.parse(line));
  } catch {
    // 坏行跳过
  }
}

const out = [];
const missing = [];
let improvedTitle = 0;
let noise = 0;
let totalSummaryChars = 0;
const todo = Number.isFinite(LIMIT) ? cards.slice(0, LIMIT) : cards;

for (const card of todo) {
  const sections = parseArchive(card.src);
  if (!sections || !sections.length) {
    missing.push(card.cardId);
    out.push(card);
    continue;
  }
  const v2 = buildV2(card, sections);
  if (v2.title !== card.title) improvedTitle += 1;
  if (v2.tier === 'noise') noise += 1;
  totalSummaryChars += v2.summary.length;
  out.push(v2);
}

fs.writeFileSync(OUT_JSONL, out.map((c) => JSON.stringify(c)).join('\n') + '\n', 'utf8');

const md = [
  '# 上下文索引（v2 回填）',
  '',
  '> 每行一段被归纳的对话；原文在 src 列，直接 read 文件即可取回。tier=noise 的是运行时快照段，不必看。',
  '',
  '| 日期 | 标题 | 区间 | 决策 | tier | 原文 |',
  '|---|---|---|---|---|---|',
  ...out.map((c) => {
    const safe = (v) => String(v ?? '').replace(/\|/g, '\\|');
    return `| ${c.date} | ${safe(c.title)} | ${c.range[0]}-${c.range[1]} | ${safe(c.rationale || '—')} | ${c.tier} | ${safe(c.src)} |`;
  }),
  '',
].join('\n');
fs.writeFileSync(OUT_MD, md, 'utf8');

console.log(JSON.stringify({
  ok: true,
  cards: cards.length,
  processed: out.length,
  improvedTitle,
  noise,
  missingSrc: missing.length,
  missingSample: missing.slice(0, 5),
  avgSummaryChars: Math.round(totalSummaryChars / Math.max(1, out.length)),
  outJsonl: OUT_JSONL,
  outMd: OUT_MD,
}, null, 2));





