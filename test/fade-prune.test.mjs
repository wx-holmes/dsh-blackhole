/**
 * 重复剪枝落盘测试（2026-12-01）：用假会话验证 pruneDuplicates 真的只替换第二份，
 * 并且先记 compaction/prune、再替换 tool/result，指针带归档区间。
 */
import assert from 'node:assert/strict';
import { pruneDuplicates } from '../src/modules/fold/index.js';

const big = 'abc'.repeat(800); // 2400 字符
const mk = (seq, text) => ({
  seq,
  type: 'tool/result',
  data: { toolCallId: `call-${seq}`, message: { role: 'tool', content: [{ type: 'text', text }] } },
});
const events = { 1: mk(1, big), 2: mk(2, big), 3: mk(3, `${big}X`), 4: mk(4, 'short') };
const calls = [];
const session = {
  surface: { nodes: [1, 2, 3, 4] },
  eventAt: (seq) => events[seq],
  deriveEventMessage: (event) => event.data.message,
  append: (type, data, opts) => calls.push({ type, data, opts }),
};

const result = pruneDuplicates({
  session,
  start: 1,
  end: 4,
  meter: { estimateMessage: () => 100 },
  config: { minChars: 1000, maxBlocks: 16, maxRatio: 0.35, keepRecentRatio: 0 },
  archiveHint: '1-4',
});

assert.equal(result.pruned, 1, '只剪一份重复');
assert.equal(result.seqs[0], 2, '剪的是第二份');
assert.ok(result.charsSaved > 2000);
assert.equal(calls.length, 2, '先 prune 再 replace');
assert.equal(calls[0].type, 'compaction/prune');
assert.equal(calls[1].type, 'tool/result');
const marker = calls[1].data.message.content[0].text;
assert.equal(calls[1].data.toolCallId, 'call-2', '替换时保留 data 其它字段（toolCallId）');
assert.ok(marker.includes('重复内容') && marker.includes('1-4') && marker.includes('seq 1'), '指针要指回第一份和归档区间');
console.log('PASS  重复剪枝只换第二份，先记 prune 再替换，指针带 seq 与归档区间');
console.log('\nfade-prune: 1/1 pass');

