#!/usr/bin/env node
/**
 * 索引定位（2026-12-02）：给「会话 + seq」找到它落在哪个归档文件、哪张卡。
 *
 * 用法：
 *   node scripts/where.mjs --session session-e804cd5a --seq 3987
 *   node scripts/where.mjs --seq 3987 --all        # 跨会话找
 *   node scripts/where.mjs --session e804cd5a --seq 3987 --json
 *
 * 数据源：<archiveRoot>/index.v2.jsonl（优先）与 index.jsonl；卡片区间 [range] 与 src。
 */
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const flag = (n, d) => {
  for (let i = 0; i < argv.length; i++) if (argv[i] === `--${n}`) return argv[i + 1] ?? d;
  return d;
};
const has = (n) => argv.includes(`--${n}`);
const ROOT = flag('root', 'A:\\tongwen\\self\\context');
const SESSION = flag('session', '');
const SEQ = Number(flag('seq', '0'));
const ALL = has('all');
const JSON_OUT = has('json');

if (!SEQ) {
  console.error('用法：node scripts/where.mjs --session <前缀> --seq <seq>');
  process.exit(2);
}

function loadCards() {
  const cards = [];
  for (const name of ['index.v2.jsonl', 'index.jsonl']) {
    const file = path.join(ROOT, name);
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const c = JSON.parse(line);
        if (c && Array.isArray(c.range) && c.range.length === 2) cards.push(c);
      } catch {
        /* 坏行跳过 */
      }
    }
  }
  // v2 优先：同 cardId 去重
  const seen = new Set();
  return cards.filter((c) => (seen.has(c.cardId) ? false : (seen.add(c.cardId), true)));
}

const hits = loadCards().filter((c) => {
  const okSession = ALL || !SESSION || String(c.sid ?? c.session ?? '').includes(SESSION);
  return okSession && c.range[0] <= SEQ && SEQ <= c.range[1];
});

if (JSON_OUT) {
  console.log(JSON.stringify({ seq: SEQ, session: SESSION || null, count: hits.length, hits }, null, 2));
} else if (!hits.length) {
  console.log(`没有卡片覆盖 seq ${SEQ}${SESSION ? `（session 含 ${SESSION}）` : ''}`);
} else {
  console.log(`seq ${SEQ} 落在 ${hits.length} 张卡里：`);
  for (const c of hits) {
    const exists = c.src && fs.existsSync(c.src) ? '在' : '缺';
    console.log(`  ${c.cardId}  ${String(c.sid ?? '').slice(0, 24)}…  区间 ${c.range[0]}-${c.range[1]}  文件${exists}`);
    if (c.src) console.log(`    ${c.src}`);
  }
}
