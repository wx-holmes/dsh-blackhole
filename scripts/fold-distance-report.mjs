#!/usr/bin/env node
/**
 * 折叠距离报告：把「折叠事件」和「账本每轮用量」接起来，看折叠之后每一轮到底贵在哪、干活效率变没变。
 *
 * 用法：
 *   node fold-distance-report.mjs [--sid 23491b66] [--day 2026-11-30] [--days 2]
 *
 * 数据源：
 *   A:\dsh-home\blackhole\events.jsonl            （折叠事件 compact.archived）
 *   A:\tongwen\logs\账本\data\usage-events.jsonl   （每轮 input/output/cacheRead/ctx）
 *
 * 输出：按「距上次折叠多少轮」分桶的 轮次数 / ctx 均值 / 输出均值 / 缓存命中 / 完整价输入均值，
 *       以及折叠当轮的额外成本。
 */
import fs from 'node:fs';

const BH_EVENTS = 'A:\\dsh-home\\blackhole\\events.jsonl';
const LEDGER = 'A:\\tongwen\\logs\\账本\\data\\usage-events.jsonl';

const argv = process.argv.slice(2);
const arg = (name, def = null) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : def;
};
const sidFilter = arg('sid');
const dayFilter = arg('day');
const days = Number(arg('days', 0)) || 0;

const folds = [];
for (const line of fs.readFileSync(BH_EVENTS, 'utf8').split('\n')) {
  if (!line) continue;
  let e;
  try {
    e = JSON.parse(line);
  } catch {
    continue;
  }
  if (e.type !== 'compact.archived') continue;
  const sid = e.payload?.session;
  if (!sid) continue;
  const ts = Date.parse(e.ts);
  if (!Number.isFinite(ts)) continue;
  folds.push({ sid, ts, start: e.payload.start, end: e.payload.end, events: e.payload.events });
}
folds.sort((a, b) => a.ts - b.ts);

const cutoff = dayFilter
  ? Date.parse(`${dayFilter}T00:00:00+08:00`)
  : days > 0
    ? Date.now() - days * 86400000
    : 0;

const turns = [];
for (const line of fs.readFileSync(LEDGER, 'utf8').split('\n')) {
  if (!line) continue;
  let r;
  try {
    r = JSON.parse(line);
  } catch {
    continue;
  }
  if (sidFilter && !String(r.sid).includes(sidFilter)) continue;
  if (r.ts < cutoff) continue;
  turns.push(r);
}
turns.sort((a, b) => a.ts - b.ts);

/** 每轮找它之前最近一次同会话折叠。 */
function lastFold(sid, ts) {
  let found = null;
  for (const f of folds) {
    if (f.sid !== sid) continue;
    if (f.ts <= ts) found = f;
    else break;
  }
  return found;
}

const buckets = new Map([
  ['0-49', []],
  ['50-99', []],
  ['100-199', []],
  ['200+', []],
]);
let foldTurnCost = [];
let baselineInput = [];

for (const t of turns) {
  const f = lastFold(t.sid, t.ts);
  const turnsSince = f ? turns.filter((x) => x.sid === t.sid && x.ts > f.ts && x.ts <= t.ts).length : null;
  const key = turnsSince == null ? '无折叠' : turnsSince <= 49 ? '0-49' : turnsSince <= 99 ? '50-99' : turnsSince <= 199 ? '100-199' : '200+';
  if (!buckets.has(key)) buckets.set(key, []);
  buckets.get(key).push({ ...t, turnsSince });
  if (turnsSince != null && turnsSince <= 2) foldTurnCost.push(t.input);
  else baselineInput.push(t.input);
}

const avg = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const pct = (x) => `${x.toFixed(1)}%`;

console.log(`折叠 ${folds.length} 次，账本轮 ${turns.length}（${sidFilter ?? '全部会话'}${dayFilter ? '，' + dayFilter : ''}）\n`);
console.log('距上次折叠  轮次   ctx均值     输出/轮   缓存命中   完整价输入/轮');
for (const [key, list] of buckets) {
  if (!list.length) continue;
  const ctx = avg(list.map((x) => x.ctx));
  const out = avg(list.map((x) => x.output));
  const hit = avg(list.map((x) => (x.cacheRead + x.input > 0 ? (x.cacheRead / (x.cacheRead + x.input)) * 100 : 0)));
  const inp = avg(list.map((x) => x.input));
  console.log(
    `${key.padEnd(10)} ${String(list.length).padStart(4)}   ${Math.round(ctx).toLocaleString().padStart(9)}   ${Math.round(out).toString().padStart(7)}   ${pct(hit).padStart(7)}   ${Math.round(inp).toLocaleString().padStart(10)}`
  );
}
console.log(
  `\n折叠当轮（≤2轮）完整价输入均值 ${Math.round(avg(foldTurnCost)).toLocaleString()}，其它轮 ${Math.round(avg(baselineInput)).toLocaleString()}`
);
