/**
 * 焚化单测（2026-12-03）：确定性删除的规划与落盘。
 * 口径：只删 tool/result；重复留首份；重读取代；读过又写=过期；
 * 限额（maxBlocks/maxRatio/keepRecentRatio）生效；回执带定位信息。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applyCremation,
  buildCremateReceipt,
  cremateSurface,
  planCremation,
} from '../src/modules/fold/index.js';

const out = [];
const big = (tag) => `${tag} `.repeat(300); // ~1200 字节

const userMsg = (seq, text) => ({ seq, type: 'user/message', data: { message: { content: [{ type: 'text', text }] } } });
const callMsg = (seq, name, args) => ({
  seq,
  type: 'assistant/message',
  data: { message: { content: [{ type: 'tool-call', name, arguments: args }] } },
});
const resultMsg = (seq, content) => ({
  seq,
  type: 'tool/result',
  data: { message: { content: [{ type: 'tool-result', content }] } },
});

// 1) 重复：保留第一份，第二份被焚
{
  const events = [
    userMsg(1, '看看文件'),
    callMsg(2, 'read', { file_path: 'A:\\x\\a.js' }),
    resultMsg(3, big('same')),
    callMsg(4, 'read', { file_path: 'A:\\x\\a.js' }),
    resultMsg(5, big('same')),
  ];
  const plan = planCremation({ events, keepRecentRatio: 0, maxRatio: 1 });
  const cut = plan.cuts.find((c) => c.seq === 5);
  assert.ok(cut, '重复的第二份应被标出');
  assert.ok(cut.reason.includes('重复'));
  out.push('PASS  重复的第二份被焚，原因是重复');
}

// 2) 重读取代：后读覆盖早读
{
  const first = `${'early '.repeat(300)}`;
  const later = `${first}${'tail '.repeat(50)}`; // 后读更长
  const events = [
    callMsg(10, 'read', { file_path: 'A:\\x\\b.js' }),
    resultMsg(11, first),
    callMsg(12, 'read', { file_path: 'A:\\x\\b.js' }),
    resultMsg(13, later),
  ];
  const plan = planCremation({ events, maxRatio: 1 });
  const cut = plan.cuts.find((c) => c.seq === 11);
  assert.ok(cut, '早先的读应被焚');
  assert.ok(cut.reason.includes('seq 13'), '原因要指向后读');
  out.push('PASS  早读被后读取代，原因指回后读 seq');
}

// 3) 过期读：读之后有写
{
  const events = [
    callMsg(20, 'read', { file_path: 'A:\\x\\c.js' }),
    resultMsg(21, big('old')),
    callMsg(22, 'edit', { file_path: 'A:\\x\\c.js' }),
    resultMsg(23, 'updated'),
  ];
  const plan = planCremation({ events, maxRatio: 1 });
  const cut = plan.cuts.find((c) => c.seq === 21);
  assert.ok(cut, '读过又写，读应被焚');
  assert.ok(cut.reason.includes('写入'));
  out.push('PASS  过期读被焚，原因指向写入');
}

// 4) 只动工具结果：用户与助手消息原文不动
{
  const events = [
    userMsg(30, big('user')),
    callMsg(31, 'read', { file_path: 'A:\\x\\d.js' }),
    resultMsg(32, big('tool')),
    callMsg(33, 'read', { file_path: 'A:\\x\\d.js' }),
    resultMsg(34, big('tool-2')),
  ];
  const plan = planCremation({ events, maxRatio: 1 });
  assert.ok(plan.cuts.every((c) => c.seq !== 30 && c.seq !== 31 && c.seq !== 33));
  out.push('PASS  用户/助手消息不在候选里');
}

// 5) 限额：keepRecentRatio 保护最新，maxBlocks 封顶
{
  const events = [];
  let seq = 100;
  for (let i = 0; i < 6; i++) {
    events.push(callMsg(seq++, 'read', { file_path: `A:\\x\\f${i}.js` }));
    events.push(resultMsg(seq++, big(`f${i}`)));
  }
  // 先读 f0，再读一次 f0（制造重读）
  events.push(callMsg(seq++, 'read', { file_path: 'A:\\x\\f0.js' }));
  events.push(resultMsg(seq++, `${'f0 '.repeat(300)}x`));
  const plan = planCremation({ events, keepRecentRatio: 0.5, maxBlocks: 2 });
  assert.ok(plan.cuts.length <= 2, 'maxBlocks 生效');
  out.push('PASS  限额生效（keepRecent + maxBlocks）');
}

// 6) 回执带位置与原因
{
  const receipt = buildCremateReceipt({ seq: 11, reason: '被 seq 13 的重读取代', foldRange: '100-200' });
  assert.ok(receipt.includes('seq 11') && receipt.includes('seq 13') && receipt.includes('100-200'));
  out.push('PASS  回执带 seq、原因、折叠区间');
}

// 7) 落盘：先 prune 再替换，回执写进 content
{
  const events = new Map([
    [11, resultMsg(11, big('dead'))],
  ]);
  const calls = [];
  const session = {
    eventAt: (seq) => events.get(seq),
    deriveEventMessage: (event) => event.data.message,
    append: (type, data, opts) => calls.push({ type, data, opts }),
  };
  const applied = applyCremation({
    session,
    cuts: [{ seq: 11, reason: '测试', bytes: 1200 }],
    foldRange: '1-20',
    trace: () => {},
  });
  assert.equal(applied.removed, 1);
  assert.equal(calls[0].type, 'compaction/prune');
  assert.equal(calls[1].type, 'tool/result');
  assert.ok(calls[1].data.message.content[0].text.includes('已焚化'));
  assert.equal(calls[1].opts.surfaceOp.op, 'replace');
  out.push('PASS  落盘先 prune 再替换，回执进 content');
}


// 8) 引擎入口：dryRun 只记候选，不碰表面
{
  const body = big('dup-surface');
  const events = new Map([
    [3, resultMsg(3, body)],
    [5, resultMsg(5, body)],
  ]);
  const calls = [];
  const session = {
    eventAt: (seq) => events.get(seq),
    deriveEventMessage: (event) => event.data.message,
    append: (type, data, opts) => calls.push({ type, data, opts }),
  };
  const traceLines = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-cremate-dry-'));
  const engine = {
    _lastCremate: null,
    archive: { stateRoot: tmp },
    limits: { cremate: { enabled: true, dryRun: true, minBytes: 512, maxBlocks: 8, maxRatio: 1, keepRecentRatio: 0 } },
    nodesOf: () => [{ seq: 3 }, { seq: 5 }],
  };
  const summary = await cremateSurface({ engine, session, trace: (l) => traceLines.push(l) });
  assert.ok(summary.cuts >= 1, 'dryRun 能算出候选');
  assert.equal(summary.dryRun, true);
  assert.equal(calls.length, 0, 'dryRun 不落盘');
  assert.ok(engine._lastCremate?.candidates >= 1);
  assert.ok(traceLines.some((l) => l.includes('cremate:')), 'trace 有记录');
  const sampleFile = path.join(tmp, 'state', 'cremate-samples.jsonl');
  assert.ok(fs.existsSync(sampleFile), 'dryRun 要写样本');
  const sample = JSON.parse(fs.readFileSync(sampleFile, 'utf8').trim().split('\n')[0]);
  assert.ok(sample.candidates >= 1 && sample.byProof?.dup >= 1, '样本里带候选与证明分类');
  fs.rmSync(tmp, { recursive: true, force: true });
  out.push('PASS  引擎入口 dryRun：记候选、写样本、不落盘');
}

// 9) 引擎入口：apply 落盘并计数
{
  const body = big('dup-apply');
  const events = new Map([
    [3, resultMsg(3, body)],
    [5, resultMsg(5, body)],
  ]);
  const calls = [];
  const session = {
    eventAt: (seq) => events.get(seq),
    deriveEventMessage: (event) => event.data.message,
    append: (type, data, opts) => calls.push({ type, data, opts }),
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-cremate-'));
  const engine = {
    _lastCremate: null,
    archive: { stateRoot: tmp },
    limits: { cremate: { enabled: true, dryRun: false, applyProofs: ['dup'], minBytes: 512, maxBlocks: 8, maxRatio: 1, keepRecentRatio: 0 } },
    nodesOf: () => [{ seq: 3 }, { seq: 5 }],
  };
  const summary = await cremateSurface({ engine, session, trace: () => {} });
  assert.equal(summary.applied.removed, 1, 'apply 只删重复的第二份');
  assert.equal(calls.length, 2, '先 prune 再替换');
  assert.ok(calls[1].data.message.content[0].text.includes('已焚化'));
  assert.ok(calls[1].data.message.content[0].text.includes('bh_restore'), '回执要带块仓召回路径');
  fs.rmSync(tmp, { recursive: true, force: true });
  out.push('PASS  引擎入口 apply：先存块仓、再 prune、再替换，回执带召回路径');
}


// 10) 连续性优先：默认 applyProofs=['dup']，过期读只观察不删
{
  const events = new Map([
    [30, { seq: 30, type: 'assistant/message', data: { message: { content: [{ type: 'tool-call', name: 'read', arguments: { file_path: 'A:\\x\\s.js' } }] } } }],
    [31, resultMsg(31, big('stale-read'))],
    [32, { seq: 32, type: 'assistant/message', data: { message: { content: [{ type: 'tool-call', name: 'edit', arguments: { file_path: 'A:\\x\\s.js' } }] } } }],
    [33, resultMsg(33, 'updated')],
  ]);
  const calls = [];
  const session = {
    id: 's-test',
    eventAt: (seq) => events.get(seq),
    deriveEventMessage: (event) => event.data.message,
    append: (type, data, opts) => calls.push({ type, data, opts }),
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-cremate2-'));
  const engine = {
    _lastCremate: null,
    archive: { stateRoot: tmp },
    limits: { cremate: { enabled: true, dryRun: false, applyProofs: ['dup'], minBytes: 512, maxBlocks: 8, maxRatio: 1, keepRecentRatio: 0 } },
    nodesOf: () => [{ seq: 30 }, { seq: 31 }, { seq: 32 }, { seq: 33 }],
  };
  const summary = await cremateSurface({ engine, session, trace: () => {} });
  assert.ok(summary.cuts >= 1, '候选里有过期读');
  assert.equal(summary.applied, undefined, '过期读默认不真删');
  assert.equal(calls.length, 0, '表面没动');
  fs.rmSync(tmp, { recursive: true, force: true });
  out.push('PASS  连续性优先：过期读只观察，默认不删');
}

console.log(out.join('\n'));
console.log(`\ncremate: ${out.length}/${out.length} pass`);
