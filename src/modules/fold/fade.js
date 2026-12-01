import { planDuplicatePrune } from './dedup.js';

/**
 * 先剪后折（2026-11-07）。
 *
 * 为什么要这层：折叠的耗时几乎全在 prefill——摘要器要把这一段的 token 全读一遍。
 * 而长会话里大头是老工具输出（一次 PowerShell 几百 KB 的 JSON）。把这些中段剪掉：
 *   - 不花模型，毫秒级；
 *   - 摘要要读的 token 立刻少三到五成；
 *   - 段变小后，一次能折更多历史，折叠次数跟着下降。
 *
 * 与官方 tool-result-pruner 的关系：口径照抄（头 + 标记 + 尾，按码点切，不拆代理对），
 * 但作用范围不同——pruner 是整场扫，我们只在「已经确定要折的那一段」里剪，
 * 而且是**归档之后**才剪：原文已经进黑洞仓，剪掉的只是给摘要器看的那一份。
 */

/** 兜底标记（拿不到 seq / 归档路径时用；正常走 buildFadeMarker）。 */
export const FADE_MARKER = '\n\n[... 工具输出中段已剪，原文在黑洞归档里 ...]\n\n';

/**
 * 淡化标记（2026-12-02 升级）：一眼看到「这是哪一条、原文在哪、怎么取回」。
 * 形如：中段已剪：seq 3987 · 折叠 3892-4050 · 2026-12-02；原文 A:\...\<sid>\<date>\3892-4050.md（读该文件 seq 3987 段可取回）
 */
export function buildFadeMarker({ seq, range = '', date = '', archiveRoot = '', sessionId = '' } = {}) {
  const bits = [`中段已剪：seq ${seq ?? '?'}`];
  if (range) bits.push(`折叠 ${range}`);
  if (date) bits.push(date);
  let where = '原文在黑洞归档';
  if (archiveRoot && date && range && sessionId) {
    const file = `${archiveRoot}\\${sessionId}\\${date}\\${range}.md`.replace(/\\+/g, '\\');
    where = `原文 ${file}（读该文件 seq ${seq} 段可取回；也可按卡片 src 取）`;
  }
  return `\n\n[... ${bits.join(' · ')}；${where} ...]\n\n`;
}

const DEFAULTS = { thresholdChars: 4096, headChars: 2048, tailChars: 512 };

/** 解析并校验剪裁预算；坏配置只降级为「不剪」，不抛。 */
export function resolveFadeConfig(options = {}) {
  const pick = (value, fallback) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.trunc(n) : fallback;
  };
  const thresholdChars = pick(options.fadeMinChars, DEFAULTS.thresholdChars);
  const headChars = pick(options.fadeHeadChars, DEFAULTS.headChars);
  const tailChars = pick(options.fadeTailChars, DEFAULTS.tailChars);
  if (headChars + tailChars >= thresholdChars) {
    return { thresholdChars: DEFAULTS.thresholdChars, headChars: DEFAULTS.headChars, tailChars: DEFAULTS.tailChars };
  }
  return { thresholdChars, headChars, tailChars };
}

/** 数码点（不拆代理对）。 */
export function codePointLength(text) {
  return Array.from(String(text ?? '')).length;
}

function measureContent(blocks) {
  let chars = 0;
  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (block?.type === 'text') chars += codePointLength(block.text);
  }
  return chars;
}

/**
 * 把一段内容里过大的文本中段换成标记，保留其余块与非文本块的顺序。
 * 返回新内容；未超预算返回 null。
 */
export function fadeContent(blocks, config, markerText = FADE_MARKER) {
  const totalChars = measureContent(blocks);
  if (totalChars <= config.thresholdChars) return null;
  const removedStart = config.headChars;
  const removedEnd = totalChars - config.tailChars;
  const out = [];
  let consumed = 0;
  let markerInserted = false;
  for (const block of blocks) {
    if (block?.type !== 'text') {
      out.push(block);
      continue;
    }
    const points = Array.from(block.text ?? '');
    const blockStart = consumed;
    const blockEnd = blockStart + points.length;
    const headEnd = Math.min(points.length, Math.max(0, removedStart - blockStart));
    const tailStart = Math.min(points.length, Math.max(0, removedEnd - blockStart));
    const marker =
      blockStart < removedEnd && blockEnd > removedStart && !markerInserted ? markerText : '';
    if (marker.length > 0) markerInserted = true;
    const text = points.slice(0, headEnd).join('') + marker + points.slice(tailStart).join('');
    if (text.length > 0) out.push({ ...block, text });
    consumed = blockEnd;
  }
  if (!markerInserted) return null;
  return out;
}

/**
 * 在一段 surface 区间里剪工具输出。
 *
 * @returns {{faded:number, charsBefore:number, charsAfter:number, seqs:number[]}}
 *   失败一律当成「没剪」，绝不影响外层压缩。
 */
export function fadeRange({
  session,
  start,
  end,
  meter,
  config,
  archiveRoot = '',
  archiveDate = '',
  archiveHint = '',
  trace = () => {},
}) {
  const result = { faded: 0, charsBefore: 0, charsAfter: 0, seqs: [] };
  try {
    const nodes = session?.surface?.nodes;
    if (!Array.isArray(nodes) || nodes.length === 0) return result;
    const startIdx = nodes.findIndex((seq) => Number(seq) === Number(start));
    const endIdx = nodes.findIndex((seq) => Number(seq) === Number(end));
    if (startIdx < 0 || endIdx < 0 || startIdx > endIdx) return result;
    const targets = nodes.slice(startIdx, endIdx + 1).map(Number);
    for (const seq of targets) {
      let event;
      try {
        event = session.eventAt(seq);
      } catch {
        continue;
      }
      if (event?.type !== 'tool/result') continue;
      let original;
      try {
        original = session.deriveEventMessage(event);
      } catch {
        continue;
      }
      const markerText = buildFadeMarker({
        seq,
        range: archiveHint || `${start}-${end}`,
        date: archiveDate,
        archiveRoot,
        sessionId: session?.id,
      });
      const content = fadeContent(original?.content ?? [], config, markerText);
      if (content === null) continue;
      const before = measureContent(original.content);
      const after = measureContent(content);
      let shadowTokens = 0;
      try {
        shadowTokens = Number(meter?.estimateMessage?.(original) ?? 0);
      } catch {
        shadowTokens = 0;
      }
      try {
        session.append('compaction/prune', {
          shadowedRange: { start: seq, end: seq },
          shadowedSeqs: [seq],
          shadowedTokenCount: shadowTokens,
        });
        session.append(
          'tool/result',
          { ...event.data, message: { ...original, content } },
          {
            surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq },
            sourceEventSeqs: [seq],
          }
        );
      } catch (error) {
        trace(`  fade skip ${seq}: ${error?.message ?? error}`);
        continue;
      }
      result.faded += 1;
      result.charsBefore += before;
      result.charsAfter += after;
      result.seqs.push(seq);
    }
  } catch (error) {
    trace(`  fade failed: ${error?.message ?? error}`);
  }
  return result;
}


/**
 * 重复剪枝（2026-12-01）：完全重复的工具输出只留第一份，其余换成指针。
 *
 * 限制器在 dedup.planDuplicatePrune 里（只剪 tool/result、单块≥2k、最多16块、
 * 不超过区间35%、区间最后20%不动、第一份保留）。这里只负责落盘改写。
 *
 * 端口：pruneDuplicates({session, start, end, meter, config, trace}) -> 统计
 */
export function pruneDuplicates({ session, start, end, meter, config = {}, archiveHint = '', trace = () => {} }) {
  const result = { pruned: 0, charsSaved: 0, seqs: [] };
  try {
    const nodes = session?.surface?.nodes;
    if (!Array.isArray(nodes) || nodes.length === 0) return result;
    const startIdx = nodes.findIndex((seq) => Number(seq) === Number(start));
    const endIdx = nodes.findIndex((seq) => Number(seq) === Number(end));
    if (startIdx < 0 || endIdx < 0 || startIdx > endIdx) return result;
    const targets = nodes.slice(startIdx, endIdx + 1).map(Number);
    const events = [];
    const originals = new Map();
    for (const seq of targets) {
      let event;
      try {
        event = session.eventAt(seq);
      } catch {
        continue;
      }
      if (!event) continue;
      let original = null;
      if (event.type === 'tool/result') {
        try {
          original = session.deriveEventMessage(event);
          originals.set(seq, { original, event });
        } catch {
          original = null;
        }
      }
      events.push({ seq, type: event.type, data: { message: original ?? {} } });
    }
    const plan = planDuplicatePrune({ events, ...config });
    for (const cut of plan.cuts) {
      const hit = originals.get(cut.seq);
      if (!hit?.original) continue;
      const original = hit.original;
      const marker = `[重复内容：与 seq ${cut.keepSeq} 相同（指纹 ${cut.key}），已省去 ${cut.chars} 字符；原文见本次归档 ${archiveHint || '（黑洞仓）'}]`;
      const content = [{ type: 'text', text: marker }];
      let shadowTokens = 0;
      try {
        shadowTokens = Number(meter?.estimateMessage?.(original) ?? 0);
      } catch {
        shadowTokens = 0;
      }
      try {
        session.append('compaction/prune', {
          shadowedRange: { start: cut.seq, end: cut.seq },
          shadowedSeqs: [cut.seq],
          shadowedTokenCount: shadowTokens,
        });
        session.append(
          'tool/result',
          { ...hit.event.data, message: { ...original, content } },
          { surfaceOp: { op: 'replace', startSeq: cut.seq, endSeq: cut.seq }, sourceEventSeqs: [cut.seq] }
        );
      } catch (error) {
        trace(`  dedup-prune skip ${cut.seq}: ${error?.message ?? error}`);
        continue;
      }
      result.pruned += 1;
      result.charsSaved += cut.chars;
      result.seqs.push(cut.seq);
    }
  } catch (error) {
    trace(`  dedup-prune failed: ${error?.message ?? error}`);
  }
  return result;
}



