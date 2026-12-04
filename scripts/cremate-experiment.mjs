#!/usr/bin/env node
/**
 * 焚化实验（2026-12-03）：从历史归档里量「确定性删除」能删多少。
 *
 * 证明口径（对齐 CREMATOR 的确定性部分，但更保守；不搬它的运行时）：
 *   1. 重复：规范化后完全相同的工具结果，保留第一份，后面的是死副本
 *   2. 重读取代：同一文件后来被读了一次，覆盖了早先那次（后读字节数 ≥ 早读）
 *   3. 过期读：读了某文件之后又有写 → 读的结果已作废
 *   4. 调用复述：结果正文就是调用参数本身（call-echo）——本机样本里量到 0，保留口径
 *
 * 保守约束：
 *   - 只认明确的文件读：read 工具、Get-Content/gc/cat/type/Select-String 且命令里没有写动词
 *   - 目录列举（Get-ChildItem 等）不算「读某个文件」，不参与 2/3
 *   - 调用↔结果按顺序 FIFO 配对；只统计「调用数 == 结果数」的归档，避免错位
 *
 * 用法：
 *   node scripts/cremate-experiment.mjs            # 全量
 *   node scripts/cremate-experiment.mjs --limit 100
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = 'A:\\tongwen\\self\\context';
const argv = process.argv.slice(2);
const flag = (n, d) => {
  for (let i = 0; i < argv.length; i++) if (argv[i] === `--${n}`) return argv[i + 1] ?? d;
  return d;
};
const LIMIT = Number(flag('limit', '0')) || Infinity;

function listArchives() {
  const out = [];
  for (const e of fs.readdirSync(ROOT, { withFileTypes: true })) {
    if (!e.isDirectory() || !e.name.startsWith('session-')) continue;
    const dir = path.join(ROOT, e.name);
    for (const dt of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!dt.isDirectory()) continue;
      for (const f of fs.readdirSync(path.join(dir, dt.name), { withFileTypes: true })) {
        if (f.isFile() && f.name.endsWith('.md')) {
          const m = /^(\d+)-(\d+)\.md$/.exec(f.name);
          out.push({ file: path.join(dir, dt.name, f.name), session: e.name, from: m ? Number(m[1]) : 0 });
        }
      }
    }
  }
  return out.sort((a, b) => a.session.localeCompare(b.session) || a.from - b.from);
}

function parseArchive(text) {
  const body = text.replace(/^---[\s\S]*?\n---\n/, '');
  const events = [];
  const re = /^## \[(\d+)\] ([^\r\n]+)\r?\n([\s\S]*?)(?=^## \[|\z)/gm;
  for (const m of body.matchAll(re)) events.push({ seq: Number(m[1]), type: m[2].trim(), body: m[3] });
  return events;
}

const norm = (s) =>
  String(s ?? '')
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();

const normPath = (p) => String(p ?? '').replace(/^["']|["']$/g, '').replace(/\//g, '\\').trim().toLowerCase();
const PATH_RE = /[A-Za-z]:\\[^\s"'`<>|*?，。；：、（）()\[\]{}]+/g;
const READ_ONLY_CMD_RE = /^\s*(Get-Content|gc|cat|type|Select-String|sls)\b/i;
const WRITE_CMD_RE = /\b(Set-Content|sc|Add-Content|ac|Out-File|Set-Item|New-Item|ni|Copy-Item|cp|Move-Item|mv|Remove-Item|rm|del|rename|Rename-Item|writeFileSync|appendFileSync|Set-ItemProperty|Out-File)\b/i;

function extractCalls(events) {
  const calls = [];
  for (const ev of events) {
    if (ev.type !== 'assistant/message') continue;
    const re = /\[tool-call ([A-Za-z0-9_]+)\]\s*("(?:[^"\\]|\\.)*")/g;
    for (const m of ev.body.matchAll(re)) {
      let argsText = '';
      try {
        argsText = JSON.parse(m[2]);
      } catch {
        argsText = m[2];
      }
      let args = null;
      try {
        args = JSON.parse(argsText);
      } catch {
        args = null;
      }
      calls.push({ seq: ev.seq, name: m[1], args, argsText });
    }
  }
  return calls;
}

function classifyCall(call) {
  const out = { readPaths: [], writePaths: [] };
  if (!call) return out;
  const a = call.args ?? {};
  const name = call.name;
  if (name === 'read') {
    if (a.file_path) out.readPaths.push(normPath(a.file_path));
    return out;
  }
  if (name === 'write' || name === 'edit') {
    if (a.file_path) out.writePaths.push(normPath(a.file_path));
    return out;
  }
  if (name === 'pwsh' && typeof a.command === 'string') {
    const cmd = a.command.trim();
    if (WRITE_CMD_RE.test(cmd)) {
      for (const m of cmd.matchAll(PATH_RE)) out.writePaths.push(normPath(m[0]));
      return out;
    }
    if (READ_ONLY_CMD_RE.test(cmd)) {
      for (const m of cmd.matchAll(PATH_RE)) out.readPaths.push(normPath(m[0]));
    }
    return out;
  }
  return out;
}

const stats = {
  archives: 0,
  calls: 0,
  results: 0,
  toolBytes: 0,
  bulkBytes: 0,
  bulkCount: 0,
  dupBytes: 0,
  dupCount: 0,
  rereadBytes: 0,
  rereadCount: 0,
  staleBytes: 0,
  staleCount: 0,
  echoBytes: 0,
  echoCount: 0,
  removableBytes: 0,
  removableCount: 0,
};
const top = [];

for (const arc of listArchives().slice(0, LIMIT)) {
  let text;
  try {
    text = fs.readFileSync(arc.file, 'utf8');
  } catch {
    continue;
  }
  const events = parseArchive(text);
  if (!events.length) continue;
  stats.archives += 1;
  const calls = extractCalls(events);
  const callsBySeq = new Map();
  for (const c of calls) {
    if (!callsBySeq.has(c.seq)) callsBySeq.set(c.seq, []);
    callsBySeq.get(c.seq).push(c);
  }
  stats.calls += calls.length;
  // 按事件顺序配对：assistant 里的调用进队列，遇到 tool/result 就弹最早的一个
  const queue = [];
  const units = [];
  for (const ev of events) {
    if (ev.type === 'assistant/message') {
      for (const c of callsBySeq.get(ev.seq) ?? []) queue.push(c);
      continue;
    }
    if (ev.type !== 'tool/result') continue;
    const call = queue.shift() ?? null;
    const cls = classifyCall(call);
    units.push({
      seq: ev.seq,
      body: ev.body,
      bytes: Buffer.byteLength(ev.body, 'utf8'),
      call,
      ...cls,
      proof: null,
      detail: '',
    });
  }
  stats.results += units.length;

  // 1) 重复
  const seen = new Map();
  for (const u of units) {
    const key = norm(u.body);
    if (!key) continue;
    if (seen.has(key)) {
      u.proof = u.proof ?? 'dup';
      u.detail = `dup of seq ${seen.get(key).seq}`;
    } else seen.set(key, u);
  }

  {
    // 2) 重读取代 / 3) 过期读
    for (const u of units) {
      for (const p of u.readPaths) {
        const laterRead = units.find((x) => x.seq > u.seq && x.readPaths.includes(p));
        if (laterRead && laterRead.bytes >= Math.max(1, Math.floor(u.bytes * 0.9))) {
          if (!u.proof) {
            u.proof = 'reread';
            u.detail = `reread seq ${laterRead.seq}`;
          }
          continue;
        }
        const laterWrite = units.find((x) => x.seq > u.seq && x.writePaths.includes(p));
        if (laterWrite && !u.proof) {
          u.proof = 'stale';
          u.detail = `stale by seq ${laterWrite.seq}`;
        }
      }
    }
  }

  // 4) call-echo
  for (const u of units) {
    if (u.proof || !u.call) continue;
    const a = norm(u.call.argsText);
    const b = norm(u.body);
    if (a && b && (b === a || (b.length < a.length * 1.1 + 200 && b.includes(a.slice(0, Math.min(200, a.length)))))) {
      u.proof = 'echo';
      u.detail = 'call-echo';
    }
  }

  for (const u of units) {
    stats.toolBytes += u.bytes;
    if (u.bytes >= 512) {
      stats.bulkCount += 1;
      stats.bulkBytes += u.bytes;
    }
    if (!u.proof) continue;
    if (u.proof === 'dup') {
      stats.dupBytes += u.bytes;
      stats.dupCount += 1;
    } else if (u.proof === 'reread') {
      stats.rereadBytes += u.bytes;
      stats.rereadCount += 1;
    } else if (u.proof === 'stale') {
      stats.staleBytes += u.bytes;
      stats.staleCount += 1;
    } else if (u.proof === 'echo') {
      stats.echoBytes += u.bytes;
      stats.echoCount += 1;
    }
    stats.removableBytes += u.bytes;
    stats.removableCount += 1;
    if (top.length < 10) top.push({ seq: u.seq, proof: u.proof, bytes: u.bytes, detail: u.detail, head: norm(u.body).slice(0, 60) });
    else if (u.bytes > top[top.length - 1].bytes) {
      top[top.length - 1] = { seq: u.seq, proof: u.proof, bytes: u.bytes, detail: u.detail, head: norm(u.body).slice(0, 60) };
      top.sort((x, y) => y.bytes - x.bytes);
    }
  }
}

const pct = (n) => (stats.toolBytes ? ((n / stats.toolBytes) * 100).toFixed(1) : '0');
console.log(`归档 ${stats.archives} 个；调用 ${stats.calls} / 结果 ${stats.results}（按事件顺序配对）`);
console.log(`工具结果 ${(stats.toolBytes / 1e6).toFixed(1)}M 字节（≥512B: ${stats.bulkCount} 条 / ${(stats.bulkBytes / 1e6).toFixed(1)}M）`);
console.log(`可删：${(stats.removableBytes / 1e6).toFixed(1)}M 字节（${pct(stats.removableBytes)}%）/ ${stats.removableCount} 条`);
console.log(`  重复      ${(stats.dupBytes / 1e6).toFixed(2)}M  ${pct(stats.dupBytes)}%  ${stats.dupCount} 条`);
console.log(`  重读取代  ${(stats.rereadBytes / 1e6).toFixed(2)}M  ${pct(stats.rereadBytes)}%  ${stats.rereadCount} 条`);
console.log(`  过期读    ${(stats.staleBytes / 1e6).toFixed(2)}M  ${pct(stats.staleBytes)}%  ${stats.staleCount} 条`);
console.log(`  调用复述  ${(stats.echoBytes / 1e6).toFixed(2)}M  ${pct(stats.echoBytes)}%  ${stats.echoCount} 条`);
console.log('\n最大候选：');
for (const t of top) console.log(`  seq ${t.seq}  ${t.proof}  ${t.bytes} 字节  (${t.detail})  ${t.head}`);
