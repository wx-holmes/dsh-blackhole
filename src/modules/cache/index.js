// cache：命中顾问（纯计算）。只看「改动位置」对前缀命中的影响，不碰会话。
// 用途：给剪枝/折叠的候选排序——改动越靠后，公共前缀越长，命中越高。
/**
 * 两个字符串的公共前缀长度（字符级，做 token 前缀的代理指标）。
 */
export function sharedPrefix(a, b) {
  const x = String(a ?? '');
  const y = String(b ?? '');
  const n = Math.min(x.length, y.length);
  let i = 0;
  while (i < n && x.charCodeAt(i) === y.charCodeAt(i)) i += 1;
  return i;
}

/** 改动后的预估命中：公共前缀 / 新文本长度（0..1）。 */
export function hitRatioAfterChange(before, after) {
  const len = String(after ?? '').length;
  if (!len) return 0;
  return sharedPrefix(before, after) / len;
}

/**
 * 预算有限时，剪哪一批：先剪最早的 K 个 vs 先剪最晚的 K 个。
 * 公共前缀由「最早被改动的位置」决定，所以先剪最晚的不差于先剪最早的。
 * @param {{seq:number, text:string}[]} events
 * @param {number[]} cutSeqs 候选 seq（超过预算的部分这轮不剪）
 * @param {number} limit 本轮最多剪几个
 */
export function compareCutOrder(events = [], cutSeqs = [], limit = 4) {
  const before = events.map((e) => e.text).join('\n');
  const render = (cuts) => {
    const set = new Set(cuts);
    return events.map((e) => (set.has(e.seq) ? '[已去重]' : e.text)).join('\n');
  };
  const sorted = [...cutSeqs].sort((a, b) => a - b);
  const asc = sorted.slice(0, limit);
  const desc = sorted.slice(-limit);
  return {
    beforeLen: before.length,
    asc: { ratio: hitRatioAfterChange(before, render(asc)), cuts: asc },
    desc: { ratio: hitRatioAfterChange(before, render(desc)), cuts: desc },
  };
}

/**
 * 折叠范围：改动点越靠后，公共前缀越长。给候选 range 算预估命中。
 * @param {string} before 折叠前的全文
 * @param {{start:number,end:number}}[] ranges
 */
export function compareFoldStarts(before, ranges = []) {
  const text = String(before ?? '');
  return ranges.map((r) => {
    const s = Math.max(0, Math.min(Number(r.start) || 0, text.length));
    const e = Math.max(s, Math.min(Number(r.end) || 0, text.length));
    const after = text.slice(0, s) + '[摘要]' + text.slice(e);
    return { start: s, end: e, ratio: hitRatioAfterChange(text, after) };
  });
}

export { planFoldWindow } from './policy.js';
