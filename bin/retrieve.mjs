#!/usr/bin/env node
/**
 * 召回检索口（召回评测 v1 契约版，2026-11-10 21:4x）。
 *
 * 契约：handoff/研究/召回检索口契约.md
 * 用法：node bin/retrieve.mjs --query "克劳德的救赎用的什么模型" --topK 5
 * 输出：stdout 一行 JSON {ok, query, latencyMs, candidates:[{session,seqFrom,seqTo,score,slice,folded}]}
 *
 * 书同文侧直接：
 *   node A:\tongwen\scratch\recall-eval-v1.mjs --cmd "node A:\dsh-plugins\dsh-blackhole\bin\retrieve.mjs --query {q} --topK {topK}"
 *
 * 两点口径写在前面，省得被当成 bug：
 * 1. `session` 一律全 id（短前缀会让 restore_span 回 E_NO_SESSION）。
 * 2. `folded` 恒为 true：冷库只存「已经被折叠出去」的区间——能在这检索到的，
 *    就是当时被搬出上下文的那批原文。所以冷库召回率本身就是折叠后召回率。
 */
import { ColdStore, ColdStoreError } from '../src/modules/coldstore/index.js';

const argv = process.argv.slice(2);
const flag = (names, dflt = '') => {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    for (const name of names) {
      if (a === `--${name}`) return argv[i + 1] ?? dflt;
      if (a.startsWith(`--${name}=`)) return a.slice(name.length + 3);
    }
  }
  return dflt;
};

const query = (flag(['query', 'q']) || '').trim();
const topK = Math.min(20, Math.max(1, Number(flag(['topK', 'topk', 'top'], '5')) || 5));
// 阈值（2026-11-10 21:5x，书同文要的）：不达标直接给空数组，别硬凑 topK。
// minScore 用 0~1 的 score；minCoverage 用 0~1 的加权覆盖率。
const minScore = Number(flag(['minScore', 'minscore'], '0')) || 0;
const minCoverage = Number(flag(['minCoverage', 'mincoverage'], '0')) || 0;
// 停用词门槛（每片都出现的词占比达到它就丢）：默认 0.9；书同文排查时可用 --ubiquitous 0.5 试
const ubiquitousRatio = Number(flag(['ubiquitous'], '0.9')) || 0.9;
const root =
  flag(['root']) ||
  process.env.BLACKHOLE_COLD_STORE ||
  'A:\\tongwen\\self\\context\\billion-context\\coldstore';

if (!query) {
  console.log(JSON.stringify({ ok: false, code: 'E_NO_QUERY', message: '要 --query "..."', candidates: [] }));
  process.exit(0); // 契约要求 stdout 是 JSON；退出码留给脚本崩溃
}

try {
  const store = new ColdStore({ root });
  const started = Date.now();
  const result = store.searchSpans({ query, topK, ubiquitousRatio });
  const latencyMs = Date.now() - started;

  const candidates = result.hits
    .map((hit) => ({
      session: hit.session,
      seqFrom: hit.seqFrom,
      seqTo: hit.seqTo,
      // 契约里 score 是可选的相关性分（0~1 更通用）；BM25 原始分也带一份，方便回溯
      score: hit.norm ?? Number(Math.min(1, hit.score / 120).toFixed(3)),
      rawScore: hit.score,
      coverage: hit.coverage,
      hitTokens: hit.hitTokens,
      slice: hit.file,
      folded: true,
      snippet: hit.snippet,
    }))
    .filter((c) => c.score >= minScore && c.coverage >= minCoverage);

  console.log(
    JSON.stringify({
      ok: true,
      query,
      topK,
      latencyMs,
      scanned: result.scanned,
      tokens: result.tokens,
      effectiveTokens: result.effectiveTokens,
      minScore,
      minCoverage,
      candidates,
    })
  );
} catch (error) {
  const code = error instanceof ColdStoreError ? error.code : 'E_INTERNAL';
  console.log(JSON.stringify({ ok: false, code, message: String(error?.message ?? error), candidates: [] }));
}
