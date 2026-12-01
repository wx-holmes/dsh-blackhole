#!/usr/bin/env node
/**
 * 召回检索口 · 倒排版（2026-11-11 03:5x，主人批的倒排窗口）。
 *
 * 契约与 bin/retrieve.mjs 完全一致（stdout 一行 JSON），区别只在「怎么找候选片」：
 *   · 有 .index/inv-v1.bin → 走倒排（只算候选片），目标 p50 < 100ms
 *   · 没索引 / 索引过期 → 自动回退老路 searchSpans（不报错，也不改数）
 *   · 查询含单字中文（老路径按单字匹配，索引没有单字）→ 回退老路，保证同口径
 *
 * 老文件（bin/retrieve.mjs、src/coldstore.js）一个字节都没改：
 * 三同验收里 E3E31D79 / E99B2C8A 依然能对上。
 *
 * 用法：
 *   node bin/retrieve-idx.mjs --query "克劳德的救赎用的什么模型" --topK 5
 *   node bin/retrieve-idx.mjs --query "..." --topK 20 --no-index   # 强制老路径对照
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import { ColdStore, ColdStoreError, tokenizeQuery } from '../src/modules/coldstore/index.js';
import { loadInvertedIndex, searchIndexed } from '../src/modules/coldstore/index.js';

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
const minScore = Number(flag(['minScore', 'minscore'], '0')) || 0;
const minCoverage = Number(flag(['minCoverage', 'mincoverage'], '0')) || 0;
const ubiquitousRatio = Number(flag(['ubiquitous'], '0.9')) || 0.9;
const root =
  flag(['root']) ||
  process.env.BLACKHOLE_COLD_STORE ||
  'A:\\tongwen\\self\\context\\billion-context\\coldstore';
const noIndex = argv.includes('--no-index') || argv.includes('--index=0');

if (!query) {
  console.log(JSON.stringify({ ok: false, code: 'E_NO_QUERY', message: '要 --query "..."', candidates: [] }));
  process.exit(0);
}

const needsScanFallback = () => false; // 索引已收中文单字（2026-11-11 03:5x），不再需要回退；保留函数位方便以后加条件

try {
  const store = new ColdStore({ root });
  const tokens = tokenizeQuery(query);
  const started = Date.now();
  let index = null;
  let used = 'scan';
  let result = null;
  if (!noIndex && !needsScanFallback(tokens)) {
    index = loadInvertedIndex(root);
    if (index) {
      // 索引必须和当前 manifest 对得上，否则当没有（冷库新增片后自动回退，重建即恢复）
      const manifestSha = (() => {
        try {
          return crypto.createHash('sha256').update(fs.readFileSync(store.manifestPath())).digest('hex').slice(0, 16);
        } catch {
          return '';
        }
      })();
      if (manifestSha && index.meta.manifestSha && manifestSha !== index.meta.manifestSha) index = null;
    }
    if (index) {
      result = searchIndexed(store, index, { query, topK, ubiquitousRatio });
      used = 'index';
    }
  }
  if (!result) result = store.searchSpans({ query, topK, ubiquitousRatio });
  const latencyMs = Date.now() - started;

  // 片级目录（2026-11-13）：本地 8b 给每片写的「一句话主题 + 关键词」。
  // 有这个文件就把 topic 挂到候选上；没有就 null，不影响任何数。
  const topics = new Map();
  try {
    const topicsPath = `${root}\\.index\\slice-topics.jsonl`;
    if (fs.existsSync(topicsPath)) {
      for (const line of fs.readFileSync(topicsPath, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try {
          const row = JSON.parse(line);
          if (row.file) topics.set(row.file, { topic: row.topic ?? null, keywords: Array.isArray(row.keywords) ? row.keywords : [] });
        } catch {}
      }
    }
  } catch {}

  const candidates = result.hits
    .map((hit) => ({
      session: hit.session,
      seqFrom: hit.seqFrom,
      seqTo: hit.seqTo,
      // 片内定位（A 方案）：seqHint = 最稀有命中词往前找最近的 seq 标记；seqCandidates 最多 3 个
      seqHint: hit.seqHint ?? null,
      seqCandidates: hit.seqCandidates ?? [],
      score: hit.norm ?? Number(Math.min(1, hit.score / 120).toFixed(3)),
      rawScore: hit.score,
      coverage: hit.coverage,
      hitTokens: hit.hitTokens,
      slice: hit.file,
      folded: true,
      snippet: hit.snippet,
      topic: topics.get(hit.file)?.topic ?? null,
      keywords: topics.get(hit.file)?.keywords ?? [],
    }))
    .filter((c) => c.score >= minScore && c.coverage >= minCoverage);

  console.log(
    JSON.stringify({
      ok: true,
      query,
      topK,
      latencyMs,
      path: used,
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
