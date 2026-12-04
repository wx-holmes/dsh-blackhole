// fold/cremate：确定性删除（2026-12-03，吸收记忆焚化工的「删整条 + 回执」思路）
//
// 只删「能证明已经没用」的工具结果，整条换成一条短回执：
//   1. 重复     —— 规范化后完全相同的工具结果，保留第一份，后面的是死副本
//   2. 重读取代 —— 同一文件后来被读了一次，覆盖了早先那次（后读字节数 ≥ 早读）
//   3. 过期读   —— 读了某文件之后又有写，读的结果已作废
//
// 保守边界（和剪枝同一套思路）：
//   - 只动 tool/result，绝不碰 user/assistant 原话
//   - 只认明确的文件读：read 工具、Get-Content/gc/cat/type/Select-String；目录列举不参与
//   - 单条 ≥ minBytes（默认 512）才处理，短块不动
//   - 最多 maxBlocks 条、占总字节不超过 maxRatio、区间最后 keepRecentRatio 不动
//   - 不碰最近 keepRecentRatio 的部分，避免拆掉正在用的上下文
//
// 端口：
//   planCremation({ events, ...限制 }) -> { cuts, savedBytes, intervalBytes, candidates }
//   applyCremation({ session, cuts, meter, trace }) -> { removed, charsSaved }
import fs from 'node:fs';
import path from 'node:path';
import { trace as defaultTrace } from './trace.js';

const PATH_RE = /[A-Za-z]:\\[^\s"'`<>|*?，。；：、（）()\[\]{}]+/g;
const READ_ONLY_CMD_RE = /^\s*(Get-Content|gc|cat|type|Select-String|sls)\b/i;
const WRITE_CMD_RE =
  /\b(Set-Content|sc|Add-Content|ac|Out-File|Set-Item|New-Item|ni|Copy-Item|cp|Move-Item|mv|Remove-Item|rm|del|rename|Rename-Item|writeFileSync|appendFileSync|Set-ItemProperty|Out-File)\b/i;

export function normalizeCremateText(text) {
  return String(text ?? '')
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

function normPath(p) {
  return String(p ?? '')
    .replace(/^["']|["']$/g, '')
    .replace(/\//g, '\\')
    .trim()
    .toLowerCase();
}

function blocksOf(event) {
  const content = event?.data?.message?.content;
  return Array.isArray(content) ? content : [];
}

function resultText(event) {
  for (const block of blocksOf(event)) {
    if (block?.type === 'tool-result') {
      if (typeof block.content === 'string') return block.content;
      if (Array.isArray(block.content)) return block.content.map((b) => b?.text ?? '').join('\n');
      if (block.content != null) return JSON.stringify(block.content);
    }
    if (block?.type === 'text') return String(block.text ?? '');
  }
  return typeof event?.data?.text === 'string' ? event.data.text : '';
}

function callsOf(event) {
  const out = [];
  for (const block of blocksOf(event)) {
    if (block?.type === 'tool-call') out.push({ name: block.name, args: block.arguments ?? null });
  }
  return out;
}

function classifyCall(call) {
  const out = { readPaths: [], writePaths: [] };
  if (!call) return out;
  const a = call.args && typeof call.args === 'object' ? call.args : {};
  if (call.name === 'read') {
    if (typeof a.file_path === 'string') out.readPaths.push(normPath(a.file_path));
    return out;
  }
  if (call.name === 'write' || call.name === 'edit') {
    if (typeof a.file_path === 'string') out.writePaths.push(normPath(a.file_path));
    return out;
  }
  if (call.name === 'pwsh' && typeof a.command === 'string') {
    const cmd = a.command.trim();
    if (WRITE_CMD_RE.test(cmd)) {
      for (const m of cmd.matchAll(PATH_RE)) out.writePaths.push(normPath(m[0]));
      return out;
    }
    if (READ_ONLY_CMD_RE.test(cmd)) {
      for (const m of cmd.matchAll(PATH_RE)) out.readPaths.push(normPath(m[0]));
    }
  }
  return out;
}

/**
 * 纯计算：给一段事件（按 surface 顺序），算出哪些 tool/result 可以整条焚化。
 * 不碰 IO、不改会话；被删的 seq 在 cuts 里，由 applyCremation 落盘。
 */
export function planCremation({
  events = [],
  minBytes = 512,
  maxBlocks = 8,
  maxRatio = 0.15,
  keepRecentRatio = 0.1,
} = {}) {
  const list = Array.isArray(events) ? events : [];
  const queue = [];
  const units = [];
  let intervalBytes = 0;

  for (let i = 0; i < list.length; i += 1) {
    const event = list[i];
    if (!event) continue;
    if (event.type === 'assistant/message') {
      for (const call of callsOf(event)) queue.push(call);
      continue;
    }
    if (event.type !== 'tool/result') continue;
    const text = resultText(event);
    const bytes = Buffer.byteLength(text, 'utf8');
    intervalBytes += bytes;
    const call = queue.shift() ?? null;
    const cls = classifyCall(call);
    units.push({ seq: event.seq, text, bytes, index: i, call, ...cls, proof: null, reason: '' });
  }

  // 1) 重复：保留第一份
  const seen = new Map();
  for (const unit of units) {
    const key = normalizeCremateText(unit.text);
    if (!key || unit.bytes < minBytes) continue;
    if (seen.has(key)) {
      unit.proof = unit.proof ?? 'dup';
      unit.reason = unit.reason || `重复（首份 seq ${seen.get(key).seq}）`;
    } else seen.set(key, unit);
  }

  // 2) 重读取代 / 3) 过期读
  for (const unit of units) {
    if (unit.proof || unit.bytes < minBytes) continue;
    for (const p of unit.readPaths) {
      const laterRead = units.find((x) => x.seq > unit.seq && x.readPaths.includes(p));
      if (laterRead && laterRead.bytes >= Math.max(1, Math.floor(unit.bytes * 0.9))) {
        unit.proof = 'reread';
        unit.reason = `被 seq ${laterRead.seq} 的重读取代`;
        break;
      }
      const laterWrite = units.find((x) => x.seq > unit.seq && x.writePaths.includes(p));
      if (laterWrite) {
        unit.proof = 'stale';
        unit.reason = `被 seq ${laterWrite.seq} 的写入作废`;
        break;
      }
    }
  }

  const keepFrom = Math.floor(list.length * (1 - keepRecentRatio));
  const candidates = units.filter((u) => u.proof && u.index < keepFrom);
  const budget = intervalBytes * maxRatio;
  const cuts = [];
  let savedBytes = 0;
  for (const unit of candidates.slice(0, maxBlocks)) {
    if (savedBytes + unit.bytes > budget) break;
    cuts.push({ seq: unit.seq, bytes: unit.bytes, proof: unit.proof, reason: unit.reason });
    savedBytes += unit.bytes;
  }
  return { cuts, savedBytes, intervalBytes, candidates: candidates.length, skippedByBudget: candidates.length - cuts.length };
}

/** 回执：一眼能看到「删了哪条、为什么、去哪找」。 */
export function buildCremateReceipt({ seq, reason = '', foldRange = '', blockId = '' } = {}) {
  const bits = [`已焚化：seq ${seq ?? '?'}`];
  if (reason) bits.push(reason);
  if (foldRange) bits.push(`折叠区间 ${foldRange}`);
  if (blockId) bits.push(`原文块 ${blockId.split('_').slice(-2).join('_')}（bh_restore 可取回）`);
  else bits.push('原始输出仍在会话日志，折叠后按 seq 可在归档找回');
  return `[${bits.join(' · ')}]`;
}

/** 把计划落盘：先记 compaction/prune，再整条替换成回执。 */
export function applyCremation({
  session,
  cuts = [],
  foldRange = '',
  store = null,
  sessionId = '',
  trace = defaultTrace,
} = {}) {
  const result = { removed: 0, charsSaved: 0, seqs: [] };
  for (const cut of cuts) {
    let event;
    try {
      event = session?.eventAt?.(cut.seq);
    } catch {
      continue;
    }
    if (!event) continue;
    let original;
    try {
      original = session.deriveEventMessage(event);
    } catch {
      continue;
    }
    const text = resultText(event);
    // 连续性优先：删之前先把原文存进块仓，回执带块 id（bh_restore 一条命令可取回）。
    let blockId = '';
    if (store) {
      try {
        const block = store.put({
          content: text,
          title: `焚化原文 seq ${cut.seq}`,
          source: `cremate:${sessionId || 'session'}:${cut.seq}`,
          tags: ['cremate'],
        });
        blockId = block?.id ?? '';
      } catch (error) {
        trace(`  cremate store skip ${cut.seq}: ${error?.message ?? error}`);
      }
    }
    const receipt = [{ type: 'text', text: buildCremateReceipt({ seq: cut.seq, reason: cut.reason, foldRange, blockId }) }];
    try {
      session.append('compaction/prune', {
        shadowedRange: { start: cut.seq, end: cut.seq },
        shadowedSeqs: [cut.seq],
        shadowedTokenCount: 0,
      });
      session.append(
        'tool/result',
        { ...event.data, message: { ...original, content: receipt } },
        { surfaceOp: { op: 'replace', startSeq: cut.seq, endSeq: cut.seq }, sourceEventSeqs: [cut.seq] }
      );
    } catch (error) {
      trace(`  cremate skip ${cut.seq}: ${error?.message ?? error}`);
      continue;
    }
    result.removed += 1;
    result.charsSaved += Buffer.byteLength(text, 'utf8');
    result.seqs.push(cut.seq);
  }
  return result;
}


/**
 * 引擎入口：在当前会话表面上跑一轮焚化计划。
 * dryRun=true 只记候选（写 _lastCremate + trace），不碰表面。
 */
export async function cremateSurface({ engine, session, store = null, trace = defaultTrace } = {}) {
  const cfg = engine?.limits?.cremate;
  if (!cfg?.enabled) return null;
  const nodes = engine.nodesOf?.(session) ?? [];
  const events = [];
  for (const node of nodes) {
    const seq = Number(node?.seq);
    if (!Number.isFinite(seq)) continue;
    try {
      const ev = session?.eventAt?.(seq);
      if (ev) events.push({ ...ev, seq });
    } catch {
      /* 单条读不到就跳过 */
    }
  }
  const plan = planCremation({ events, ...cfg });
  const byProof = {};
  for (const cut of plan.cuts) byProof[cut.proof] = (byProof[cut.proof] ?? 0) + 1;
  // 连续性优先：默认只真删「重复」——同样的内容还在上下文里活着，删了也不会丢信息。
  // 重读/过期读会丢原文，默认只观察；要开由 applyProofs 显式点名。
  const allowed = new Set(Array.isArray(cfg.applyProofs) ? cfg.applyProofs : ['dup']);
  const applCuts = cfg.dryRun ? [] : plan.cuts.filter((cut) => allowed.has(cut.proof));
  const summary = {
    candidates: plan.candidates,
    cuts: plan.cuts.length,
    bytes: plan.savedBytes,
    byProof,
    applyProofs: [...allowed],
    dryRun: cfg.dryRun,
  };
  if (!cfg.dryRun && applCuts.length) {
    let blocks = store;
    if (!blocks) {
      try {
        const { BlockStore } = await import('../blocks/index.js');
        blocks = new BlockStore({ stateRoot: engine.archive?.stateRoot });
      } catch {
        blocks = null;
      }
    }
    summary.applied = applyCremation({ session, cuts: applCuts, store: blocks, sessionId: session?.id ?? '', trace });
  }
  engine._lastCremate = summary;
  // 样本记录（2026-12-04 主人要：做好样本、不着急变；先记帧，不删东西）
  try {
    if (cfg.sample !== false && engine.archive?.stateRoot) {
      const dir = path.join(engine.archive.stateRoot, 'state');
      fs.mkdirSync(dir, { recursive: true });
      const row = {
        ts: new Date().toISOString(),
        at: Date.now(),
        session: String(session?.id ?? '').slice(0, 28),
        candidates: summary.candidates,
        cuts: summary.cuts,
        bytes: summary.bytes,
        byProof: summary.byProof,
        dryRun: summary.dryRun,
        applyProofs: summary.applyProofs,
      };
      fs.appendFileSync(path.join(dir, 'cremate-samples.jsonl'), JSON.stringify(row) + '\n', 'utf8');
    }
  } catch {
    /* 样本写失败不影响主流程 */
  }
  trace(`  cremate: candidates=${summary.candidates} cuts=${summary.cuts} bytes=${summary.bytes} dryRun=${cfg.dryRun}`);
  if (summary.applied) trace(`  cremate applied: removed=${summary.applied.removed} charsSaved=${summary.applied.charsSaved} seqs=${summary.applied.seqs.join(',')}`);
  return summary;
}
