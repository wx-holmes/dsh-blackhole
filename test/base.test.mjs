/**
 * base 单测（2026-12-02 模块矩阵补）：公共程序只存一份，先钉住它们的行为。
 */
import assert from 'node:assert/strict';
import {
  archivePath,
  contentHash,
  defaultArchiveRoot,
  defaultStateRoot,
  idempotencyKey,
  rangeHash,
  sha256,
} from '../src/modules/base/index.js';

const out = [];
assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
out.push('PASS  sha256 对齐标准向量');

assert.equal(rangeHash(1, 5), rangeHash(1, 5));
assert.notEqual(rangeHash(1, 5), rangeHash(1, 6));
out.push('PASS  rangeHash 只认区间');

const events = [
  { seq: 1, type: 'user/message', data: { message: 'a' } },
  { seq: 2, type: 'assistant/message', data: { message: 'b' } },
];
assert.equal(contentHash(events), contentHash([...events]));
assert.notEqual(contentHash(events), contentHash([{ ...events[0], seq: 9 }, events[1]]));
out.push('PASS  contentHash 稳定且认 seq');

assert.ok(idempotencyKey({ sid: 's', start: 1, end: 2, cHash: 'c' }).length === 64);
out.push('PASS  idempotencyKey 规整');

assert.equal(defaultArchiveRoot(), 'A:\\tongwen\\self\\context');
assert.ok(defaultStateRoot().includes('blackhole'));
assert.ok(
  archivePath({ root: 'A:\\root', sid: 'session:x', date: '2026-12-02', start: 1, end: 2 }).endsWith('1-2.md')
);
out.push('PASS  paths 默认根与归档路径');

console.log(out.join('\n'));
console.log(`\nbase: ${out.length}/${out.length} pass`);
