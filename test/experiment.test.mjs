/** layout 定向实验开关单测：只数目标会话、够数自动关、写样本、叫醒一次。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createExperiment } from '../src/modules/layout/index.js';

const out = [];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-exp-'));
const sampleFile = path.join(tmp, 'samples.jsonl');
const wakes = [];
const make = (over = {}) =>
  createExperiment({
    config: {
      enabled: true,
      targets: ['session-a'],
      folds: 2,
      sampleFile,
      ...over,
    },
    onWake: (msg) => wakes.push(msg),
  });

// 1) 非目标会话不计
{
  const exp = make();
  exp.onFold('session-b', { tokens: 1 });
  assert.equal(exp.state.folds, 0);
  assert.equal(exp.armed, true);
  out.push('PASS  非目标会话不计');
}

// 2) 目标会话够数自动关，样本落盘，叫醒一次
{
  fs.rmSync(sampleFile, { force: true });
  const exp = make();
  exp.onFold('session-a', { tokens: 100, faded: 1 });
  assert.equal(exp.armed, true);
  exp.onFold('session-a', { tokens: 200, faded: 2 });
  assert.equal(exp.armed, false);
  assert.equal(exp.state.folds, 2);
  const lines = fs.readFileSync(sampleFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.filter((r) => r.type === 'fold').length, 2);
  assert.equal(lines.filter((r) => r.type === 'finish').length, 1);
  assert.equal(wakes.length, 1);
  assert.ok(wakes[0].includes('2 次折叠'));
  out.push('PASS  够数自动关 + 样本 + 叫醒一次');
}

// 3) 关掉后 text 为空、不再计数
{
  const exp = make({ folds: 1 });
  assert.equal(exp.text('【P0】约束'), '【P0】约束');
  exp.onFold('session-a');
  assert.equal(exp.text('【P0】约束'), '');
  const before = exp.state.folds;
  exp.onFold('session-a');
  assert.equal(exp.state.folds, before);
  out.push('PASS  关掉后不再进提示');
}

// 4) 手动停：样本记 manual，不叫醒
{
  fs.rmSync(sampleFile, { force: true });
  wakes.length = 0;
  const exp = make({ folds: 99 });
  exp.onFold('session-a');
  exp.stop('manual');
  const lines = fs.readFileSync(sampleFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.at(-1).reason, 'manual');
  assert.equal(wakes.length, 0);
  assert.equal(exp.armed, false);
  out.push('PASS  手动停不叫醒');
}

// 5) enabled=false 时完全不启用
{
  const exp = make({ enabled: false });
  assert.equal(exp.armed, false);
  assert.equal(exp.text('x'), '');
  out.push('PASS  enabled=false 不启用');
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(out.join('\n'));
console.log(`\nexperiment: ${out.length}/${out.length} pass`);
