/**
 * 卡检索单测（2026-11-30）：v2 回填 + searchCards 的端口。
 * 盯三件事：
 *   1. 同一 cardId 时 v2 覆盖 v1（回填版优先）
 *   2. 排序按「覆盖几个词」优先，noise 段默认不返回
 *   3. 空 query / 没配置 archiveRoot 返回明确错误码，不抛业务异常之外的怪东西
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadCards, searchCards, termsOf } from '../src/modules/cards/index.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-cards-search-'));
const card = (id, title, summary, extra = {}) => ({
  cardId: id,
  title,
  date: '2026-11-30',
  range: [1, 10],
  summary,
  rationale: '',
  src: `A:\\tongwen\\self\\context\\session-x\\2026-11-30\\1-10.md`,
  tags: [],
  tier: 'hot',
  ...extra,
});

fs.writeFileSync(
  path.join(dir, 'index.jsonl'),
  [
    card('bh_a', 'This is an automatically generated c…', '旧卡：bili 相关'),
    card('bh_b', '折叠阈值讨论', '旧卡：阈值 0.6'),
    card('bh_c', '运行时快照', '无实质内容', { tier: 'noise' }),
  ]
    .map((c) => JSON.stringify(c))
    .join('\n') + '\n',
  'utf8'
);
fs.writeFileSync(
  path.join(dir, 'index.v2.jsonl'),
  [
    card('bh_a', 'bili 卸载记录', '目标：卸载 billion-context；结构：A:\\dsh-plugins\\dsh-blackhole'),
    card('bh_b', '折叠阈值讨论', '目标：阈值 0.6 改 0.5', { rationale: '因为 0.6 太晚' }),
  ]
    .map((c) => JSON.stringify(c))
    .join('\n') + '\n',
  'utf8'
);

const results = [];

// 1) v2 覆盖 v1
{
  const { cards } = loadCards(dir);
  const a = cards.find((c) => c.cardId === 'bh_a');
  assert.equal(a.title, 'bili 卸载记录');
  results.push('PASS  同 cardId 时 v2 覆盖 v1');
}

// 2) 覆盖优先的排序
{
  const res = searchCards({ archiveRoot: dir, query: 'bili 卸载', limit: 5 });
  assert.equal(res.ok, true);
  assert.equal(res.hits[0].cardId, 'bh_a');
  assert.ok(res.hits[0].coverage > 0.5);
  results.push('PASS  多词查询按覆盖优先，能命中回填后的卡');
}

// 3) noise 默认不返回
{
  const normal = searchCards({ archiveRoot: dir, query: '运行时快照' });
  assert.equal(normal.count, 0);
  const withNoise = searchCards({ archiveRoot: dir, query: '运行时快照', includeNoise: true });
  assert.equal(withNoise.count, 1);
  results.push('PASS  noise 段默认跳过，includeNoise 可捞回');
}

// 4) 错误码
{
  assert.throws(() => searchCards({ archiveRoot: dir, query: '   ' }), (e) => e.code === 'E_EMPTY_QUERY');
  assert.throws(() => searchCards({ archiveRoot: '', query: 'x' }), (e) => e.code === 'E_NO_ROOT');
  results.push('PASS  空 query / 缺 archiveRoot 有明确错误码');
}

// 5) 词切分
{
  assert.ok(termsOf('卸载 billion').includes('卸载'));
  assert.ok(termsOf('多模态验证').includes('多模'));
  results.push('PASS  中文长词补二元组');
}

fs.rmSync(dir, { recursive: true, force: true });
console.log(results.join('\n'));
console.log(`\ncards-search: ${results.length}/${results.length} pass`);
