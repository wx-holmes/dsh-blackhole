/**
 * 日轮换单测（2026-12-02 重建）：档位按本地日期差取，start 前不生效，越固化线夹住。
 */
import assert from 'node:assert/strict';
import { localDateKey, resolveDailyHorizon } from '../src/modules/runtime/index.js';

const out = [];
const cfg = { dailyHorizon: { start: '2026-12-01', ratios: [0.6, 0.7] } };

assert.equal(localDateKey(new Date(2026, 11, 2)), '2026-12-02');
out.push('PASS  localDateKey 按本地日期');

const day0 = resolveDailyHorizon(cfg, new Date(2026, 11, 1));
assert.equal(day0.dayIndex, 0);
assert.equal(day0.ratio, 0.6);
out.push('PASS  start 当天取第 0 档');

const day1 = resolveDailyHorizon(cfg, new Date(2026, 11, 2));
assert.equal(day1.dayIndex, 1);
assert.equal(day1.ratio, 0.7);
out.push('PASS  第二天取第 1 档（循环）');

assert.equal(resolveDailyHorizon(cfg, new Date(2026, 10, 30)), null);
out.push('PASS  start 之前返回 null');

const clampCfg = { dailyHorizon: { start: '2026-12-01', ratios: [0.9] } };
const clamped = resolveDailyHorizon(clampCfg, new Date(2026, 11, 1), { solidifyLine: 0.75 });
assert.equal(clamped.ratio, 0.74);
assert.equal(clamped.clamped, true);
out.push('PASS  越固化线夹到 0.74 并标记 clamped');

console.log(out.join('\n'));
console.log(`\nrotation: ${out.length}/${out.length} pass`);
