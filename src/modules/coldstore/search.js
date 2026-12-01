// coldstore/search：最小检索口（2026-12-02 从 ColdStore 拆出）
import { snippetAround, stripInjected, tokenizeQuery } from './text.js';
import { ColdStoreError } from './store.js';

  /**
   * 最小检索口（2026-11-10 21:3x，中枢要的）：给 query，返回候选片。
   *
   * 排序交给评测方，这里只做「谁像」的粗排。踩过两个坑，记在这：
   * 1. 21:44 首跑：纯覆盖率被「注入的人格/记忆前缀」吃满（命中 0.1、误召回 1.0）→ 改 IDF 加权。
   * 2. 21:5x 书同文复核：0–399 片老排第一，就是前缀在带偏分数 → 算分前剥掉注入块（stripInjected）。
   *
   * @returns {{query, tokens, effectiveTokens, scanned, hits:Array}}
   */
export function searchSpans(store, { query, topK = 10, maxSnippet = 160, session = '', ubiquitousRatio = 0.9, stripInjected: strip = true } = {}) {
    const q = String(query ?? '').trim();
    if (!q) throw new ColdStoreError('E_NO_QUERY', 'query 不能为空');
    const tokens = tokenizeQuery(q);
    if (!tokens.length) throw new ColdStoreError('E_NO_QUERY', 'query 切不出词（至少给两个字）');
    // 词组补强试过了（2026-11-10 21:46）：加 3~5 字连写片段作高权特征，命中率反而 0.3 → 0.2
    // （「交接总目录」这类词组在别的片里也常出现，权重抬高反而挤掉了真正的片）。
    // 先关掉，留函数备用；要再试就把它打开、用评测样本重跑。
    const phrases = [];
    const allTokens = [...tokens];
    const filter = session ? store.resolveSession(String(session)) : '';
    const rows = store.manifest().filter((row) => !filter || row.session === filter);

    // 第一遍：把片读进内存（182 片约 20MB），顺手记「每片出现了哪些 query 词」
    const docs = [];
    let scanned = 0;
    const df = new Map(allTokens.map((t) => [t, 0]));
    // 所有 query 词拼一个正则（长词在前），一片只扫一趟——这是为 p50 300ms 做的。
    // 用零宽前瞻 (?=(...)) 才能连着重叠也算到（「记忆宫殿」里同时有 忆宫/宫殿），
    // 否则会漏掉一半 2-gram；每次 exec 后手工把 lastIndex 推一格，避免零宽死循环。
    const escaped = [...allTokens].sort((a, b) => b.length - a.length).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const tokenSource = escaped.join('|');
    const tokenRegex = () => new RegExp(`(?=(${tokenSource}))`, 'g');
    for (const row of rows) {
      scanned += 1;
      let text;
      try {
        // 走整库明文 + 偏移索引：一次读 20MB，比逐片 182 次 readFileSync 快一大截
        const corpus = store.corpus(strip);
        const span = corpus.idx[row.file];
        if (!span) continue;
        text = corpus.text.slice(span[0], span[0] + span[1]);
      } catch {
        continue; // 单片坏了不拖垮整次检索；完整性另有 readSpan 的 sha256 把关
      }
      // 不再对全文做 replace(/\s+/g,' ') —— 20MB 复制一遍就是几百毫秒，片段等命中后再整理。
      const present = [];
      const counts = new Map();
      const re = tokenRegex();
      let m;
      while ((m = re.exec(text)) !== null) {
        const token = m[1];
        if (!counts.has(token)) present.push(token);
        counts.set(token, (counts.get(token) ?? 0) + 1);
        re.lastIndex = m.index + 1;
      }
      docs.push({ row, text, present, counts, len: text.length });
    }

    for (const doc of docs) for (const t of doc.present) df.set(t, (df.get(t) ?? 0) + 1);
    const total = docs.length;
    const ubiquitous = new Set(allTokens.filter((t) => total > 0 && df.get(t) / total >= ubiquitousRatio));
    const effectiveTokens = allTokens.filter((t) => !ubiquitous.has(t));
    // 全都被当停用词时（比如只查「记忆」这种泛词），退一步：用全部词算，至少别交白卷
    const scoringTokens = effectiveTokens.length > 0 ? effectiveTokens : allTokens;
    const phraseSet = new Set(phrases);
    const weight = new Map(
      scoringTokens.map((t) => {
        const d = df.get(t) ?? 0;
        const base = phraseSet.has(t) ? 2 : 1;
        return [t, (Math.log((total + 1) / (d + 1)) + 1) * base];
      })
    );
    const weightSum = scoringTokens.reduce((n, t) => n + weight.get(t), 0) || 1;
    // BM25（2026-11-10 22:1x，中枢批的一轮）：k1=1.2 b=0.75；片越长 tf 越打折，
    // 免得 400 条的长片靠「词多」压过真正相关的小片段。
    const k1 = 1.2;
    const b = 0.75;
    const avgLen = docs.reduce((n, d) => n + d.len, 0) / Math.max(1, docs.length) || 1;
    const idf = new Map(
      scoringTokens.map((t) => {
        const d = df.get(t) ?? 0;
        return [t, Math.log(1 + (total - d + 0.5) / (d + 0.5))];
      })
    );

    const hits = [];
    for (const doc of docs) {
      const hit = scoringTokens.filter((t) => doc.counts.has(t));
      if (!hit.length) continue;
      let raw = 0;
      let covered = 0;
      let occurrences = 0;
      for (const t of hit) {
        const tf = doc.counts.get(t) ?? 0;
        const norm = tf / (tf + k1 * (1 - b + (b * doc.len) / avgLen));
        raw += (idf.get(t) ?? 0) * norm * (k1 + 1);
        covered += weight.get(t);
        occurrences += Math.min(tf, 20);
      }
      const coverage = covered / weightSum;
      const score = Number((raw * 10).toFixed(2));
      const normalized = Number((1 - Math.exp(-raw / 6)).toFixed(4));
      // 片段用「最稀有」的命中词定位，别老落在人格前缀里
      const rarest = [...hit].sort((a, b2) => (df.get(a) ?? 0) - (df.get(b2) ?? 0))[0];
      hits.push({
        session: doc.row.session,
        seqFrom: doc.row.seqFrom,
        seqTo: doc.row.seqTo,
        file: doc.row.file,
        score,
        norm: normalized,
        coverage: Number(coverage.toFixed(3)),
        hitTokens: hit,
        snippet: snippetAround(doc.text, rarest, maxSnippet).replace(/\s+/g, ' '),
      });
    }
    hits.sort((a, b) => b.score - a.score || a.seqFrom - b.seqFrom);
    return {
      query: q,
      tokens,
      effectiveTokens,
      stopTokens: [...ubiquitous],
      scanned,
      hits: hits.slice(0, Math.max(1, Number(topK) || 10)),
    };
}
