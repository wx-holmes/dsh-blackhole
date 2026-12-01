#!/usr/bin/env node
/**
 * 冷库检索 CLI（2026-11-10 21:4x，中枢要的「最小检索口」）。
 *
 * 评测用：给一条 query，返回候选片（session + seq 区间 + 分数 + 片段），
 * 排序不做调参，交给书同文那边算命中率/误召回。
 *
 * 用法：
 *   node scripts/search-coldstore.mjs "记忆宫殿 上限"            # 前 10 条
 *   node scripts/search-coldstore.mjs "金价" --top 5 --json      # 机读
 *   node scripts/search-coldstore.mjs "fold 冷却" --session session-cacb1b48
 *
 * 环境：BLACKHOLE_COLD_STORE 覆盖冷库目录。
 */
import { ColdStore, ColdStoreError } from '../src/modules/coldstore/index.js';

const args = process.argv.slice(2);
const flags = new Map();
const positional = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a.startsWith('--')) {
    const key = a.slice(2);
    const next = args[i + 1];
    if (next && !next.startsWith('--')) {
      flags.set(key, next);
      i += 1;
    } else {
      flags.set(key, true);
    }
  } else {
    positional.push(a);
  }
}

const query = positional.join(' ').trim();
if (!query) {
  console.error('用法：node scripts/search-coldstore.mjs "<query>" [--top 10] [--session <id前缀>] [--json]');
  process.exit(2);
}

const root =
  flags.get('root') ||
  process.env.BLACKHOLE_COLD_STORE ||
  'A:\\tongwen\\self\\context\\billion-context\\coldstore';

const topK = Number(flags.get('top') ?? 10);
const asJson = Boolean(flags.get('json'));

try {
  const store = new ColdStore({ root });
  const started = Date.now();
  const result = store.searchSpans({ query, topK, session: flags.get('session') || '' });
  const elapsedMs = Date.now() - started;

  if (asJson) {
    console.log(JSON.stringify({ ...result, elapsedMs }, null, 2));
  } else {
    console.log(`query: ${result.query}`);
    console.log(`切词(${result.tokens.length}): ${result.tokens.join(' / ')}`);
    console.log(`扫了 ${result.scanned} 片，${elapsedMs}ms，命中 ${result.hits.length} 条`);
    for (const [i, hit] of result.hits.entries()) {
      console.log(`\n${i + 1}. [${hit.score}] ${hit.session} ${hit.seqFrom}-${hit.seqTo}  覆盖 ${hit.coverage}`);
      console.log(`   ${hit.snippet}`);
    }
    if (!result.hits.length) console.log('\n没有命中。');
  }
} catch (error) {
  if (error instanceof ColdStoreError) {
    console.error(`[${error.code}] ${error.message}`);
    process.exit(1);
  }
  throw error;
}
