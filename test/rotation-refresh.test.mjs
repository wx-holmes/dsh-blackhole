/**
 * 跨零点刷新单测（2026-12-02 重建）：档位变了要改 config，同一档不重复改。
 */
import assert from 'node:assert/strict';
import { refreshDailyHorizon } from '../src/modules/runtime/index.js';

const out = [];
const config = {
  dailyHorizon: { start: '2026-12-01', ratios: [0.6, 0.7] },
  thresholdRatio: 0.9,
  eventHorizon: 0.9,
};

const first = refreshDailyHorizon(config, new Date(2026, 11, 2));
assert.equal(first.changed, true);
assert.equal(config.thresholdRatio, 0.7);
assert.equal(config.eventHorizon, 0.7);
out.push('PASS  跨日刷新把 thresholdRatio/eventHorizon 一起改');

const second = refreshDailyHorizon(config, new Date(2026, 11, 2));
assert.equal(second.changed, false);
out.push('PASS  同一档再刷不改');

const before = refreshDailyHorizon({ dailyHorizon: { start: '2026-12-10', ratios: [0.5] } }, new Date(2026, 11, 2));
assert.equal(before.changed, false);
out.push('PASS  start 前不生效');

console.log(out.join('\n'));
console.log(`\nrotation-refresh: ${out.length}/${out.length} pass`);
