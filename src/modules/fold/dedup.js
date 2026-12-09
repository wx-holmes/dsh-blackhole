import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { sha256 } from '../base/index.js';

/**
 * 重复识别（纯计算，不碰 IO、不改会话）。
 *
 * 目的：写死自己的主因之一是重复垃圾信息把上下文撑满（同一份文件读三遍、同一条
 * 注入反复出现）。这里只做「找出来、算有多重」，剪不剪由引擎决定。
 *
 * 端口：analyze({ events, tokensOf }) -> 统计
 *   events   [{ seq, type, data }]
 *   tokensOf (seq) => 这条占多少 token（拿不到就按字符数估）
 *
 * 输出：
 *   { totalTokens, dupTokens, ratio, groups: [{ key, count, tokens, seqs }], topGroups }
 *
 * 判定口径：
 *   - 文本 < minChars（默认 200）的事件不参与，避免「好」「行」被当成重复
 *   - 先按规范化全文哈希找完全重复；再按「数字都换成 #」的近似哈希找近似重复
 *   - 重复量只算「重复出现的那几份」，第一份不算重复
 */

const DEFAULT_MIN_CHARS = 200;

export function normalizeText(text) {
  return String(text ?? '')
    .replace(/\r/g, '')
    .replace(/[0-9a-f]{8,}/gi, '#id')
    .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z?/g, '#ts')
    .replace(/\s+/g, ' ')
    .trim();
}

export function eventText(event) {
  const message = event?.data?.message ?? event?.data;
  if (!message || typeof message !== 'object') return '';
  const blocks = message.content;
  if (typeof blocks === 'string') return blocks;
  if (!Array.isArray(blocks)) return typeof event?.data?.text === 'string' ? event.data.text : '';
  return blocks
    .map((b) => {
      if (!b || typeof b !== 'object') return '';
      if (b.type === 'text') return String(b.text ?? '');
      if (b.type === 'tool-result') return typeof b.content === 'string' ? b.content : JSON.stringify(b.content ?? '');
      if (b.type === 'tool-call') return `[call ${b.name ?? ''}]`;
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

export function analyze({ events = [], tokensOf = null, minChars = DEFAULT_MIN_CHARS, topN = 5, types = null } = {}) {
  const allowTypes = Array.isArray(types) ? new Set(types) : null;
  const groups = new Map(); // 组键（首次出现的精确哈希）→ 组
  const byExact = new Map(); // 精确哈希 → 组键
  const byNear = new Map(); // 近似哈希 → 组键
  let totalTokens = 0;

  for (const event of events) {
    const raw = String(eventText(event) ?? '');
    const text = normalizeText(raw);
    const tokens = Math.max(1, Math.round((tokensOf?.(event.seq) ?? raw.length / 4) || 0));
    totalTokens += tokens;
    if (allowTypes && !allowTypes.has(event.type)) continue;
    if (text.length < minChars) continue;

    const exact = sha256(text);
    const near = sha256(text.replace(/\d+/g, '#'));
    let groupKey = byExact.get(exact) ?? byNear.get(near) ?? null;
    if (!groupKey) {
      groupKey = exact;
      groups.set(groupKey, { key: groupKey, count: 0, tokens: 0, seqs: [] });
    }
    byExact.set(exact, groupKey);
    byNear.set(near, groupKey);
    const group = groups.get(groupKey);
    group.count += 1;
    group.tokens += tokens;
    group.seqs.push(event.seq);
  }

  const repeated = [...groups.values()].filter((g) => g.count > 1);
  // 第一份算原始，多余的那些才算「重复垃圾」
  const dupTokens = repeated.reduce((sum, g) => sum + g.tokens - Math.round(g.tokens / g.count), 0);
  const ratio = totalTokens > 0 ? dupTokens / totalTokens : 0;
  const topGroups = repeated
    .map((g) => ({ ...g, seqs: g.seqs.slice(0, 20) }))
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, topN);

  return {
    totalTokens,
    dupTokens,
    ratio,
    groups: repeated.length,
    topGroups,
  };
}

/**
 * 剪枝计划（纯计算）：找出「完全重复」的工具输出，除第一份外全部标成待剪。
 *
 * 限制器（防误伤，默认值全部偏保守）：
 *   - 只剪 tool/result，绝不碰 user/assistant 的原话
 *   - 单块 ≥ minChars（默认 2000）才剪，短块不动
 *   - 只剪完全重复（规范化后整段相等），近似重复只用于触发、不用于剪
 *   - 最多剪 maxBlocks 块（默认 16），占总字符不超过 maxRatio（默认 35%）
 *   - 区间最后 keepRecentRatio（默认 20%）不剪，保住最新上下文
 *   - 第一份永远保留，指针指回它的 seq
 *
 * 端口：planDuplicatePrune({ events, tokensOf, ...限制 }) -> { cuts, savedChars }
 */
export function planDuplicatePrune({
  events = [],
  tokensOf = null,
  minChars = 2000,
  maxBlocks = 16,
  maxRatio = 0.35,
  keepRecentRatio = 0.2,
  allowedTypes = ['tool/result'],
  nearEnabled = false,
} = {}) {
  const list = Array.isArray(events) ? events : [];
  const keepFrom = Math.floor(list.length * (1 - keepRecentRatio));
  const byExact = new Map(); // 精确指纹 → 第一份 {seq, chars}
  const byNear = new Map(); // 近似指纹（数字归一）→ 第一份
  const cuts = [];
  let duplicateCuts = 0;
  let intervalChars = 0;

  for (let i = 0; i < list.length; i += 1) {
    const event = list[i];
    const raw = String(eventText(event) ?? '');
    const chars = raw.length;
    intervalChars += chars;
    if (!allowedTypes.includes(event?.type)) continue;
    if (chars < minChars) continue;
    const text = normalizeText(raw);
    const key = sha256(text);
    const near = sha256(text.replace(/\d+/g, '#'));
    const first = byExact.get(key);
    if (!first) {
      byExact.set(key, { seq: event.seq, chars });
      const nearFirst = byNear.get(near);
      if (nearFirst && nearEnabled && !byExact.has(near)) {
        // 结构相同、数字不同的近似重复：只在 nearEnabled 时剪，回执写清是近似
        if (i < keepFrom) cuts.push({ seq: event.seq, keepSeq: nearFirst.seq, key: near.slice(0, 8), chars, kind: 'near' });
      }
      if (!nearFirst) byNear.set(near, { seq: event.seq, chars });
      continue;
    }
    if (i >= keepFrom) continue;
    cuts.push({ seq: event.seq, keepSeq: first.seq, key: key.slice(0, 8), chars, kind: 'exact' });
    duplicateCuts += 1;
  }

  // 同一 seq 只算一次（exact 优先）；按 seq 倒序剪：先剪最晚的重复，
  // 前缀能多留一点（缓存友好），这是「稳定内容排前面」的落地。
  const seenCuts = new Set();
  const uniqueCuts = [];
  for (const cut of cuts) {
    if (seenCuts.has(cut.seq)) continue;
    seenCuts.add(cut.seq);
    uniqueCuts.push(cut);
  }
  uniqueCuts.sort((a, b) => b.seq - a.seq);
  const limited = uniqueCuts.slice(0, maxBlocks);
  const budget = intervalChars * maxRatio;
  const out = [];
  let savedChars = 0;
  for (const cut of limited) {
    if (savedChars + cut.chars > budget) break;
    out.push(cut);
    savedChars += cut.chars;
  }
  return { cuts: out, savedChars, intervalChars, duplicateCuts, nearCuts: cuts.filter((c) => c.kind === 'near').length, totalCuts: cuts.length, skippedByBudget: cuts.length - out.length };
}


/**
 * 触发判定（纯计算，可单测）：什么时候值得为了「重复太多」提前折一次。
 *
 * 为什么是 3 万而不是 2 万：
 *   - 3 万 token ≈ 12 万字符 ≈ 15 份大工具输出（每份 8KB），到这一步才算「撑」；
 *   - 折叠一次摘要要重读整段前缀（实测 02:32 那次折了 25 万 token、19 秒），
 *     只为省 2 万重复 token 去折，省的不如摘要花的多；
 *   - 2 万在调试时很常见（同一文件读三遍、同一条命令跑两次），那是正经干活，不是垃圾。
 *
 * 端口：shouldTriggerDedup(stats, config) -> boolean
 */
export function shouldTriggerDedup(stats, config = {}) {
  if (!stats || config.enabled === false) return false;
  const minTokens = Number(config.minTokens ?? 24000);
  const minRatio = Number(config.minRatio ?? 0.04);
  return stats.dupTokens >= minTokens && stats.ratio >= minRatio;
}

/** 去重回执：删的是重复副本，首份还在；原文存块仓，可取回。 */
export function buildDedupReceipt({ seq, keepSeq, blockId = '', kind = 'exact', diffs = [] } = {}) {
  const bits = [`已去重：seq ${seq ?? '?'} 是${kind === 'near' ? '近似重复（数字已归一）' : '完全重复'}副本`];
  if (diffs.length) bits.push(`差异 ${diffs.slice(0, 6).join('、')}`);
  if (keepSeq) bits.push(`首份 seq ${keepSeq} 仍在`);
  if (blockId) bits.push(`原文块 ${blockId.split('_').slice(-2).join('_')}（bh_restore 可取回）`);
  return `[${bits.join(' · ')}]`;
}

/**
 * 只动重复块：记 compaction/prune + 整条替换成回执，不碰别的区间。
 * 连续性：原文先存块仓，回执带块 id；会话日志里的原始事件也还在。
 */
export function applyDedupCuts({ session, cuts = [], store = null, sessionId = '', nearMaxDiff = 6, trace = () => {} } = {}) {
  const result = { removed: 0, charsSaved: 0, seqs: [], skippedDiff: 0 };
  for (const cut of cuts) {
    let event;
    try {
      event = session?.eventAt?.(cut.seq);
    } catch {
      continue;
    }
    if (!event) continue;
    let message;
    try {
      message = session.deriveEventMessage(event);
    } catch {
      continue;
    }
    const raw = String(eventText(event) ?? '');
    // 近似重复先看差异：差得太多说明不是"同一份跑两遍"，放过（连续性优先）
    let diffs = [];
    if (cut.kind === 'near' && cut.keepSeq) {
      let keepEvent = null;
      try {
        keepEvent = session?.eventAt?.(cut.keepSeq);
      } catch {
        keepEvent = null;
      }
      if (keepEvent) {
        const keepRaw = String(eventText(keepEvent) ?? '');
        diffs = diffTokens(raw, keepRaw);
        if (diffs.length > nearMaxDiff) {
          result.skippedDiff += 1;
          trace(`  dedup skip ${cut.seq}: 近似差异过大（${diffs.length} 个），不剪`);
          continue;
        }
      }
    }
    let blockId = '';
    if (store) {
      try {
        const block = store.put({
          content: raw,
          title: `去重原文 seq ${cut.seq}`,
          source: `dedup:${sessionId || 'session'}:${cut.seq}`,
          tags: ['dedup'],
        });
        blockId = block?.id ?? '';
      } catch (error) {
        trace(`  dedup store skip ${cut.seq}: ${error?.message ?? error}`);
      }
    }
    const receipt = [{ type: 'text', text: buildDedupReceipt({ seq: cut.seq, keepSeq: cut.keepSeq, blockId, kind: cut.kind, diffs }) }];
    try {
      session.append('compaction/prune', {
        shadowedRange: { start: cut.seq, end: cut.seq },
        shadowedSeqs: [cut.seq],
        shadowedTokenCount: 0,
      });
      session.append(
        'tool/result',
        { ...event.data, message: { ...message, content: receipt } },
        { surfaceOp: { op: 'replace', startSeq: cut.seq, endSeq: cut.seq }, sourceEventSeqs: [cut.seq] }
      );
    } catch (error) {
      trace(`  dedup skip ${cut.seq}: ${error?.message ?? error}`);
      continue;
    }
    result.removed += 1;
    result.charsSaved += Buffer.byteLength(raw, 'utf8');
    result.seqs.push(cut.seq);
  }
  return result;
}

/** 去重样本：一行一帧，给「观察几天」用（只写本地，不调模型）。 */
export function writeDedupSample(file, row, onError = null) {
  if (!file) return;
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(file, JSON.stringify(row) + '\n', 'utf8');
  } catch (error) {
    if (typeof onError === 'function') onError(error); // 样本写失败不影响去重
  }
}

/** 两个文本里不同的数字/id（近似的「差异」）。只取短 token，避免误报大段路径。 */
export function diffTokens(a, b) {
  const grab = (text) => new Set((String(text ?? '').match(/[0-9a-f]{4,}|\d+/gi) ?? []).map((x) => x.toLowerCase()));
  const sa = grab(a);
  const sb = grab(b);
  const out = [];
  for (const x of sa) if (!sb.has(x)) out.push(x);
  for (const x of sb) if (!sa.has(x)) out.push(x);
  return [...new Set(out)].slice(0, 20);
}

/** 冷却判断：上次剪过且没到冷却时间，就先不动。 */
export function canPruneNow(lastAtMs, nowMs, cooldownMs) {
  if (!Number.isFinite(lastAtMs) || lastAtMs <= 0) return true;
  return nowMs - lastAtMs >= Math.max(0, Number(cooldownMs ?? 0));
}
