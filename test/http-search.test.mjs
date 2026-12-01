/**
 * 检索口单测（2026-12-01）：枢纽的 http 只读能力指过来之前，先证明三件事：
 *   1. /cards/search 能按 query 返回命中，limit 生效
 *   2. 空 query 返回 400 + E_EMPTY_QUERY（不是 500）
 *   3. /health 活着，别的路径 404
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startHttpSearch } from '../src/modules/cards/index.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-http-search-'));
const card = (id, title, summary) => ({
  cardId: id,
  title,
  date: '2026-12-01',
  range: [1, 10],
  summary,
  rationale: '',
  src: 'A:\\tongwen\\self\\context\\session-x\\1-10.md',
  tags: [],
  tier: 'hot',
});
fs.writeFileSync(
  path.join(dir, 'index.jsonl'),
  [card('bh_a', '折叠阈值讨论', '目标：阈值 0.6 改 0.5'), card('bh_b', 'bili 卸载记录', '目标：卸载 billion-context')]
    .map((c) => JSON.stringify(c))
    .join('\n') + '\n',
  'utf8'
);

const server = startHttpSearch({ archiveRoot: dir, port: 0 });
await new Promise((resolve) => setTimeout(resolve, 120));
assert.ok(server.url, '服务应该拿到监听地址');
const base = server.url;

const results = [];
const health = await (await fetch(`${base}/health`)).json();
assert.equal(health.ok, true);
results.push('PASS  /health 活着');

const hit = await (await fetch(`${base}/cards/search?query=${encodeURIComponent('阈值')}&limit=1`)).json();
assert.equal(hit.ok, true);
assert.equal(hit.count, 1);
assert.equal(hit.hits[0].cardId, 'bh_a');
assert.ok(hit.hits[0].summary.includes('阈值'));
results.push('PASS  /cards/search 按 query 命中，limit 生效');

const empty = await fetch(`${base}/cards/search?query=`);
assert.equal(empty.status, 400);
const emptyBody = await empty.json();
assert.equal(emptyBody.code, 'E_EMPTY_QUERY');
results.push('PASS  空 query → 400 + E_EMPTY_QUERY');

const nope = await fetch(`${base}/nope`);
assert.equal(nope.status, 404);
results.push('PASS  别的路径 404');

server.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log(results.join('\n'));
console.log(`\nhttp-search: ${results.length}/${results.length} pass`);
