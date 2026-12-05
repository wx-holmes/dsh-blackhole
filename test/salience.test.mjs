/** 存在感分级单测：分类、重复归噪、归档解析、可减量统计。 */
import assert from 'node:assert/strict';
import { analyzeSalience, classifyBlock, looksLikeLog, parseArchive, simulateFade } from '../src/modules/salience/index.js';

const out = [];

// 1) 用户/系统原话是 S0；压缩摘要算背景
{
  assert.equal(classifyBlock({ type: 'user/message', text: '必须用 TypeScript' }).tier, 'S0');
  assert.equal(classifyBlock({ type: 'system/message', text: '你是...' }).tier, 'S0');
  assert.equal(classifyBlock({ type: 'user/message', text: '<compacted-summary> 旧摘要' }).tier, 'S2');
  out.push('PASS  S0 约束/原话与摘要区分');
}

// 2) 决策句是 S1；普通叙述是 S2
{
  assert.equal(classifyBlock({ type: 'assistant/message', text: '决策：把阈值改成 0.6，接口是 buildBaseConfig' }).tier, 'S1');
  assert.equal(classifyBlock({ type: 'assistant/message', text: '我先看看这个文件，然后再跑一次测试，看看结果怎么样。' }).tier, 'S2');
  out.push('PASS  S1 决策句与 S2 叙述区分');
}

// 3) 日志堆是 S3；短工具输出是 S2
{
  const log = Array.from({ length: 80 }, (_, i) => `2026-12-06T00:00:${String(i % 60).padStart(2, '0')}Z  dedup[abc]: hit=${i % 2}`).join('\n');
  assert.equal(looksLikeLog(log), true);
  assert.equal(classifyBlock({ type: 'tool/result', text: log }).tier, 'S3');
  assert.equal(classifyBlock({ type: 'tool/result', text: 'ok' }).tier, 'S2');
  out.push('PASS  日志堆归 S3');
}

// 4) 完全重复第二次起算 S3
{
  const body = 'x'.repeat(500);
  const stats = analyzeSalience([
    { seq: 1, type: 'tool/result', text: body },
    { seq: 2, type: 'tool/result', text: body },
  ]);
  assert.equal(stats.tiers.S3, 1);
  assert.ok(stats.noise.some((n) => n.reason.includes('完全重复')));
  out.push('PASS  完全重复第二次归 S3');
}

// 5) 归档解析 + 统计
{
  const md = [
    '---',
    'sid: x',
    '---',
    '# 黑洞归档 · 区间 1-3（3 条）',
    '## [1] user/message',
    '',
    '必须保留这条',
    '',
    '## [2] assistant/message',
    '',
    '决策：用 A 方案',
    '',
    '## [3] tool/result',
    '',
    'ok',
  ].join('\n');
  const blocks = parseArchive(md);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0].type, 'user/message');
  assert.ok(blocks[0].text.includes('必须保留'));
  const stats = analyzeSalience(blocks);
  assert.equal(stats.tiers.S0, 1);
  assert.equal(stats.tiers.S1, 1);
  assert.ok(stats.totalChars > 0);
  out.push('PASS  归档解析与分级统计');
}


// 6) 淡化模拟：低于阈值不动、高于阈值只省中段、含决策算风险
{
  const short = { seq: 1, type: 'tool/result', text: 'x'.repeat(1000) };
  const long = { seq: 2, type: 'tool/result', text: '头'.repeat(3000) + '决策：这里有关键信息' + 'x'.repeat(2000) + '尾'.repeat(300) };
  const normal = { seq: 3, type: 'tool/result', text: 'a'.repeat(3000) + 'b'.repeat(3000) };
  const r1 = simulateFade([short], { thresholdChars: 4096, headChars: 2048, tailChars: 512 });
  assert.equal(r1.fadedBlocks, 0);
  const r2 = simulateFade([long, normal], { thresholdChars: 4096, headChars: 2048, tailChars: 512 });
  assert.equal(r2.fadedBlocks, 2);
  assert.ok(r2.savedChars > 0);
  assert.equal(r2.riskHits, 1);
  const r3 = simulateFade([], {});
  assert.equal(r3.fadedBlocks, 0);
  out.push('PASS  淡化模拟（阈值/节省/风险）');
}

console.log(out.join('\n'));
console.log(`\nsalience: ${out.length}/${out.length} pass`);
