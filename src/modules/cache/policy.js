// cache/policy：折叠窗口顾问（确定性，不随机、不调模型）。
// 规则：为了命中，改动点尽量靠后；先保住最近的 retainTokens，再从尾部往前凑够要删的量。
// 纯函数：同一输入永远同一结果。
export function planFoldWindow(events = [], limits = {}) {
  const retainTokens = Math.max(0, Number(limits.retainTokens ?? 0));
  const maxFoldTokens = Math.max(1, Number(limits.maxFoldTokens ?? 350000));
  const minEvents = Math.max(1, Number(limits.minEvents ?? 2));
  const list = Array.isArray(events) ? events : [];
  if (list.length < minEvents) return { start: null, end: null, tokens: 0, skipped: true, reason: '事件太少' };

  // 从尾部往前留出 retainTokens，得到最早的「可折末尾」
  let tailTokens = 0;
  let endIdx = list.length - 1;
  while (endIdx >= 0 && tailTokens + Number(list[endIdx].tokens ?? 0) <= retainTokens) {
    tailTokens += Number(list[endIdx].tokens ?? 0);
    endIdx -= 1;
  }
  if (endIdx < minEvents - 1) return { start: null, end: null, tokens: 0, skipped: true, reason: '保留区吃掉了全部' };

  const totalTokens = list.reduce((sum, e) => sum + Number(e.tokens ?? 0), 0);
  const target = Math.min(maxFoldTokens, Math.max(0, totalTokens - retainTokens));
  if (target <= 0) return { start: null, end: null, tokens: 0, skipped: true, reason: '不需要折叠' };

  // 从 endIdx 往前累计到 target：窗口尽量短、起点尽量晚
  let sum = 0;
  let startIdx = endIdx;
  while (startIdx >= 0 && sum < target) {
    sum += Number(list[startIdx].tokens ?? 0);
    startIdx -= 1;
  }
  startIdx += 1;
  if (endIdx - startIdx + 1 < minEvents) {
    startIdx = Math.max(0, endIdx - minEvents + 1);
  }
  return {
    start: Number(list[startIdx].seq),
    end: Number(list[endIdx].seq),
    tokens: sum,
    skipped: false,
    reason: `保住尾部 ${tailTokens} tok，删 ${sum} tok`,
  };
}
