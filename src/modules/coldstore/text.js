// coldstore/text：检索词切分、注入剥离、片段（纯计算，不碰 IO）

export function tokenizeQuery(query) {
  const raw = String(query ?? '').toLowerCase();
  const out = new Set();
  for (const piece of raw.split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
    if (/[\u4e00-\u9fff]/.test(piece)) {
      if (piece.length === 1) out.add(piece);
      else for (let i = 0; i + 2 <= piece.length; i++) out.add(piece.slice(i, i + 2));
    } else if (piece.length >= 2) {
      out.add(piece);
    }
  }
  return [...out];
}

/**
 * 剥掉注入块（2026-11-10 21:5x，书同文复核提的）：
 * 归档原文里混着大量「注入给人格看的前缀」——【你是谁】【当前时间】【主动找主人】
 * 【书同文车同轨】等等，每片开头都有、内容还各时空不同，词频会把分打歪
 * （0–399 那种老片片头前缀最多，所以老排第一）。
 *
 * 做法：从标记处切到这一条消息的边界（下一个 `## [seq `），而不是整段删到片尾——
 * 注入块一般是某条消息的开头一大段，切到消息边界既去掉它，又不会误伤后面的正文。
 */
const INJECT_MARKERS = [
  '【你是谁】',
  '【书同文车同轨】',
  '【当前时间】',
  '【主动找主人',
  '【你此刻的状态】',
  '【你的身份与记忆',
];

export function stripInjected(text) {
  let out = String(text ?? '');
  for (const marker of INJECT_MARKERS) {
    let idx = out.indexOf(marker);
    let guard = 0;
    while (idx >= 0 && guard < 500) {
      guard += 1;
      const boundary = out.indexOf('\n## [seq ', idx + marker.length);
      if (boundary < 0) break; // 找不到消息边界就不动，宁可留着也别把正文切没
      out = out.slice(0, idx) + out.slice(boundary);
      idx = out.indexOf(marker, idx + marker.length);
    }
  }
  return out;
}

/**
 * 段落邻近度：在一个片里找「query 的词挤得最紧的那一段」，用它当分数。
 *
 * 做法很土但够用：拿每个词的每个出现位置当锚点，取锚点前后 radius 的窗口，
 * 把窗口里出现过的词的权重加起来；窗口越小、权重越全，分越高。
 * 三个半径各试一遍（300/800/2000 字），取最好的那个——短问句一般在 300 里就说完了，
 * 长问句得放宽到 2000 才凑得齐。
 */
export function passageCoverage(positions, weight, scoringTokens, weightSum, radii = [300, 800, 2000]) {
  const lists = [];
  for (const token of scoringTokens) {
    const list = positions.get(token);
    if (list && list.length) lists.push({ token, list, w: weight.get(token) ?? 0 });
  }
  if (!lists.length) return { coverage: 0, tightness: 0, windowChars: 0 };

  let best = { coverage: 0, tightness: 0, windowChars: 0 };
  for (const anchor of lists[0].list) {
    for (const radius of radii) {
      const lo = anchor - radius;
      const hi = anchor + radius;
      let sum = 0;
      let span = 0;
      for (const { list, w } of lists) {
        const at = lowerBound(list, lo);
        if (at < list.length && list[at] <= hi) {
          sum += w;
          span = Math.max(span, Math.min(hi, list[at]) - Math.max(lo, anchor));
        }
      }
      const coverage = sum / weightSum;
      const tightness = coverage > 0 ? 1 / (1 + Math.log2(1 + (radius * 2) / 400)) : 0;
      const score = coverage * tightness;
      if (score > best.coverage * best.tightness) {
        best = { coverage, tightness, windowChars: radius * 2 };
      }
    }
  }
  return best;
}

export function lowerBound(sorted, target) {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** query → 词组指纹：中文片段里连续的 3~5 字（每段最多取 4 个），用来抓「克劳德的救赎」这种连写。 */
export function phraseTokens(query) {  const raw = String(query ?? '').toLowerCase();
  const out = new Set();
  for (const piece of raw.split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
    if (!/[\u4e00-\u9fff]/.test(piece) || piece.length < 3) continue;
    for (const size of [3, 4, 5]) {
      for (let i = 0; i + size <= piece.length; i++) {
        out.add(piece.slice(i, i + size));
        if (out.size >= 24) return [...out];
      }
    }
  }
  return [...out];
}

export function countOccurrences(haystack, needle) {
  let count = 0;
  let at = haystack.indexOf(needle);
  while (at >= 0) {
    count += 1;
    at = haystack.indexOf(needle, at + needle.length);
  }
  return count;
}
export function snippetAround(text, token, maxChars) {
  const at = text.toLowerCase().indexOf(token);
  if (at < 0) return text.slice(0, maxChars);
  const start = Math.max(0, at - Math.floor(maxChars / 3));
  const slice = text.slice(start, start + maxChars).trim();
  return `${start > 0 ? '…' : ''}${slice}${start + maxChars < text.length ? '…' : ''}`;
}




