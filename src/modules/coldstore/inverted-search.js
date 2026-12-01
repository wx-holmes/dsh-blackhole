// coldstore/inverted-search：用倒排检索（语义与 ColdStore.searchSpans 对齐）
import { hashToken, varint } from './inverted-build.js';

export function searchIndexed(store, index, { query, topK = 10, maxSnippet = 160, session = '', ubiquitousRatio = 0.9 } = {}) {
  const q = String(query ?? '').trim();
  const tokens = (() => {
    const raw = q.toLowerCase();
    const out = new Set();
    for (const piece of raw.split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
      if (/[\u4e00-\u9fff]/.test(piece)) {
        if (piece.length === 1) out.add(piece);
        else for (let i = 0; i + 2 <= piece.length; i++) out.add(piece.slice(i, i + 2));
      } else if (piece.length >= 2) out.add(piece);
    }
    return [...out];
  })();
  if (!tokens.length) return { query: q, tokens: [], effectiveTokens: [], stopTokens: [], scanned: 0, hits: [], indexed: true };

  const { meta } = index;
  const slices = meta.slices;
  const total = slices.length;
  const avgLen = meta.avgLen || 1;
  const buf = index._buf;
  const findToken = (token) => {
    const h = hashToken(token);
    let lo = 0;
    let hi = index.nTokens - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const v = buf.readUInt32LE(index._hashBase + mid * 4);
      if (v === h) return mid;
      if (v < h) lo = mid + 1;
      else hi = mid - 1;
    }
    return -1;
  };

  const tfBySlice = new Map(); // sliceIdx -> Map<token, tf>
  const df = new Map(tokens.map((t) => [t, 0]));
  for (const token of tokens) {
    const slot = findToken(token);
    if (slot < 0) continue;
    let at = buf.readUInt32LE(index._offBase + slot * 4);
    const end = buf.readUInt32LE(index._offBase + (slot + 1) * 4);
    let slice = -1;
    while (at < end) {
      // varint：delta
      let delta = 0;
      let shift = 0;
      let byte;
      do {
        byte = buf[index._postBase + at++];
        delta |= (byte & 0x7f) << shift;
        shift += 7;
      } while (byte & 0x80);
      slice += delta + 1;
      let tf = 0;
      shift = 0;
      do {
        byte = buf[index._postBase + at++];
        tf |= (byte & 0x7f) << shift;
        shift += 7;
      } while (byte & 0x80);
      df.set(token, df.get(token) + 1);
      let m = tfBySlice.get(slice);
      if (!m) {
        m = new Map();
        tfBySlice.set(slice, m);
      }
      m.set(token, tf);
    }
  }

  const ubiquitous = new Set(tokens.filter((t) => total > 0 && (df.get(t) ?? 0) / total >= ubiquitousRatio));
  const effectiveTokens = tokens.filter((t) => !ubiquitous.has(t));
  const scoringTokens = effectiveTokens.length > 0 ? effectiveTokens : tokens;
  const weight = new Map(scoringTokens.map((t) => [t, (Math.log((total + 1) / ((df.get(t) ?? 0) + 1)) + 1)]));
  const weightSum = scoringTokens.reduce((n, t) => n + weight.get(t), 0) || 1;
  const k1 = 1.2;
  const b = 0.75;
  const idf = new Map(scoringTokens.map((t) => [t, Math.log(1 + (total - (df.get(t) ?? 0) + 0.5) / ((df.get(t) ?? 0) + 0.5))]));

  const hits = [];
  for (const [sliceIdx, counts] of tfBySlice) {
    const hit = scoringTokens.filter((t) => counts.has(t));
    if (!hit.length) continue;
    const len = buf.readUInt32LE(16 + sliceIdx * 12);
    let raw = 0;
    let covered = 0;
    for (const t of hit) {
      const tf = counts.get(t) ?? 0;
      const norm = tf / (tf + k1 * (1 - b + (b * len) / avgLen));
      raw += (idf.get(t) ?? 0) * norm * (k1 + 1);
      covered += weight.get(t);
    }
    const slice = slices[sliceIdx];
    const rarest = [...hit].sort((x, y) => (df.get(x) ?? 0) - (df.get(y) ?? 0))[0];
    hits.push({
      session: slice.session,
      seqFrom: slice.seqFrom,
      seqTo: slice.seqTo,
      file: slice.file,
      score: Number((raw * 10).toFixed(2)),
      norm: Number((1 - Math.exp(-raw / 6)).toFixed(4)),
      coverage: Number((covered / weightSum).toFixed(3)),
      hitTokens: hit,
      _rarest: rarest,
      _sliceIdx: sliceIdx,
    });
  }

  hits.sort((a, b2) => b2.score - a.score || a.seqFrom - b.seqFrom);
  const top = hits.slice(0, Math.max(1, Number(topK) || 10));
  // seq 定位只做前 10 条（topK=20 时后 10 条只给片，不找条）：每多算一条要多扫 ~700KB 明文，
  // 实测 topK=20 全算会把 p95 顶到 117ms；限 10 条后仍能覆盖常用场景。
  const SEQ_MAX_HITS = 10;
  for (let hitIdx = 0; hitIdx < top.length; hitIdx++) {
    const hit = top[hitIdx];
    const row = { file: hit.file };
    let text = '';
    try {
      text = store.plainText(row, true);
    } catch {
      text = '';
    }
    const rarest = hit._rarest;
    // 一次小写、两处复用（找片段位置 + 找 seq 位置），省掉 1MB×2 的重复复制
    const lower = text ? text.toLowerCase() : '';
    const firstAt = rarest ? lower.indexOf(rarest) : -1;
    if (firstAt >= 0) {
      const start = Math.max(0, firstAt - Math.floor(maxSnippet / 3));
      const slice = text.slice(start, start + maxSnippet).trim();
      hit.snippet = `${start > 0 ? '…' : ''}${slice}${start + maxSnippet < text.length ? '…' : ''}`.replace(/\s+/g, ' ');
    } else {
      hit.snippet = text.slice(0, maxSnippet).replace(/\s+/g, ' ');
    }
    // 片内定位（2026-11-12 06:0x，主人拍 A 方案）：只靠「最稀有的命中词」在片里的位置，
    // 往前找最近的 `## [seq N]` 标记，就能把「400 条的一叠」缩成「第几条附近」。
    // 不建新索引、不改片，纯查询时补一刀；最多给 3 个候选 seq。
    if (text && rarest && hitIdx < SEQ_MAX_HITS) {
      const seqs = [];
      let at = firstAt;
      let guard = 0;
      while (at >= 0 && seqs.length < 2 && guard < 20) {
        guard += 1;
        const marker = text.lastIndexOf('\n## [seq ', at);
        if (marker >= 0) {
          const m = /^## \[seq (\d+)\]/.exec(text.slice(marker + 1, marker + 24));
          if (m) {
            const n = Number(m[1]);
            if (!seqs.includes(n)) seqs.push(n);
          }
        }
        at = lower.indexOf(rarest, at + 1);
      }
      hit.seqHint = seqs.length ? seqs[0] : null;
      hit.seqCandidates = seqs;
    } else {
      hit.seqHint = null;
      hit.seqCandidates = [];
    }
    delete hit._rarest;
    delete hit._sliceIdx;
  }
  return { query: q, tokens, effectiveTokens, stopTokens: [...ubiquitous], scanned: tfBySlice.size, hits: top, indexed: true };
}

function snippetAround(text, token, maxChars) {
  const at = text.toLowerCase().indexOf(token);
  if (at < 0) return text.slice(0, maxChars);
  const start = Math.max(0, at - Math.floor(maxChars / 3));
  const slice = text.slice(start, start + maxChars).trim();
  return `${start > 0 ? '…' : ''}${slice}${start + maxChars < text.length ? '…' : ''}`;
}

