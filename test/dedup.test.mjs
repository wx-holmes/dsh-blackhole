/**
 * 重复识别与剪枝单测（2026-12-01）：主人要「重复到一定程度就合并剪掉」，
 * 这层保证：认得出来、数得准、限制器不误伤。
 */
import assert from 'node:assert/strict';
import { analyze, applyDedupCuts, canPruneNow, diffTokens, eventText, normalizeText, planDuplicatePrune, shouldTriggerDedup } from '../src/modules/fold/index.js';

const body = 'const a = 1;'.repeat(30); // >200 字符
const ev = (seq, text, type = 'tool/result') => ({
  seq,
  type,
  data: { message: { content: [{ type: 'text', text }] } },
});
const results = [];

// 1) 三份相同 + 两份不同 → 重复量只算多余的两份
{
  const events = [ev(1, body), ev(2, 'unique one '.repeat(30)), ev(3, body), ev(4, 'unique two '.repeat(30)), ev(5, body)];
  const stats = analyze({ events, tokensOf: () => 100 });
  assert.equal(stats.groups, 1);
  assert.equal(stats.dupTokens, 200);
  assert.ok(stats.ratio > 0.3);
  results.push('PASS  三份相同文本的重复量只算两份');
}

// 2) 短句不参与
{
  const stats = analyze({ events: [ev(1, '好'), ev(2, '好'), ev(3, '好')] });
  assert.equal(stats.groups, 0);
  assert.equal(stats.dupTokens, 0);
  results.push('PASS  短句不算重复垃圾');
}

// 3) 近似重复：数字不同但结构一样
{
  const stats = analyze({ events: [ev(1, `${body}timeout 1000`), ev(2, `${body}timeout 2000`)], tokensOf: () => 100 });
  assert.ok(stats.groups >= 1);
  results.push('PASS  数字不同但结构相同的文本能归到近似重复');
}

// 4) 文本提取口径
{
  const e = { seq: 9, type: 'tool/result', data: { message: { content: [{ type: 'tool-result', content: 'xx' }, { type: 'text', text: 'yy' }] } } };
  const t = eventText(e);
  assert.ok(String(t).includes('xx') && String(t).includes('yy'));
  assert.equal(normalizeText('a\r\n b\t c'), 'a b c');
  results.push('PASS  eventText / normalizeText 口径');
}

// 5) 只剪工具输出，不碰原话与短块
{
  const big = 'x'.repeat(3000);
  const events = [
    ev(1, big),
    ev(2, big, 'user/message'),
    ev(3, big),
    ev(4, 'short'),
    ev(5, 'short'),
  ];
  const plan = planDuplicatePrune({ events, keepRecentRatio: 0 });
  assert.equal(plan.cuts.length, 1);
  assert.equal(plan.cuts[0].seq, 3);
  assert.equal(plan.cuts[0].keepSeq, 1);
  results.push('PASS  只剪工具输出、不碰原话与短块');
}

// 6) 近似重复不剪（只用于触发）
{
  const events = [ev(1, `${'y'.repeat(3000)}1000`), ev(2, `${'y'.repeat(3000)}2000`)];
  const plan = planDuplicatePrune({ events, keepRecentRatio: 0 });
  assert.equal(plan.cuts.length, 0);
  results.push('PASS  近似重复只触发不剪枝');
}

// 7) 最近 20% 不动
{
  const big = 'z'.repeat(3000);
  const events = Array.from({ length: 10 }, (_, i) => ev(i + 1, big));
  const plan = planDuplicatePrune({ events, keepRecentRatio: 0.2 });
  assert.equal(plan.cuts.length, 3, '受 35% 预算限制，最后 2 块不动');
  results.push('PASS  区间最后 20% 不剪，且受比例预算封顶');
}

// 8) 触发器阈值：24000 / 4% 是硬线（2026-12-06 调），边界要卡准
{
  const base = { totalTokens: 400000, groups: 3 };
  assert.equal(shouldTriggerDedup({ ...base, dupTokens: 23999, ratio: 0.09 }), false, '23999 不触发');
  assert.equal(shouldTriggerDedup({ ...base, dupTokens: 24000, ratio: 0.09 }), true, '24000 触发');
  assert.equal(shouldTriggerDedup({ ...base, dupTokens: 40000, ratio: 0.039 }), false, '占比 3.9% 不触发');
  assert.equal(shouldTriggerDedup({ ...base, dupTokens: 40000, ratio: 0.04 }), true, '占比 4% 触发');
  assert.equal(shouldTriggerDedup({ ...base, dupTokens: 40000, ratio: 0.2 }, { enabled: false }), false, '关掉就不触发');
  assert.equal(
    shouldTriggerDedup({ ...base, dupTokens: 60000, ratio: 0.2 }, { minTokens: 50000 }),
    true,
    '配置可调：5 万也能触发'
  );
  results.push('PASS  触发器阈值 24000 / 4% 边界卡准，可配置');
}


// 9) 直剪：只改目标 seq，回执带首份 seq 与块 id
{
  const events = { 3: { seq: 3, type: 'tool/result', data: { message: { content: [{ type: 'text', text: body }] } } } };
  const appended = [];
  const session = {
    id: 'session-x',
    eventAt: (seq) => events[seq],
    deriveEventMessage: (event) => event.data.message,
    append: (type, data, opts) => appended.push({ type, data, opts }),
  };
  const store = { put: () => ({ id: 'bhb_test123456' }) };
  const out = applyDedupCuts({ session, cuts: [{ seq: 3, keepSeq: 1, chars: body.length }], store, sessionId: 'session-x' });
  assert.equal(out.removed, 1);
  assert.equal(appended.length, 2);
  assert.equal(appended[0].type, 'compaction/prune');
  assert.equal(appended[1].type, 'tool/result');
  const text = appended[1].data.message.content[0].text;
  assert.ok(text.includes('已去重'));
  assert.ok(text.includes('首份 seq 1 仍在'));
  assert.ok(text.includes('bh_restore'));
  assert.deepEqual(appended[1].opts.surfaceOp, { op: 'replace', startSeq: 3, endSeq: 3 });
  results.push('PASS  直剪只动目标块且回执可追溯');
}


// 10) 近似重复：默认不剪，nearEnabled 时才剪，回执标近似
{
  const body2 = 'const value = 1000;'.repeat(200);
  const nearA = { seq: 11, type: 'tool/result', data: { message: { content: [{ type: 'text', text: body2 + ' timeout 1000' }] } } };
  const nearB = { seq: 12, type: 'tool/result', data: { message: { content: [{ type: 'text', text: body2 + ' timeout 2000' }] } } };
  const off = planDuplicatePrune({ events: [nearA, nearB], minChars: 2000 });
  assert.equal(off.cuts.length, 0);
  const on = planDuplicatePrune({ events: [nearA, nearB], minChars: 2000, nearEnabled: true, maxRatio: 1, keepRecentRatio: 0 });
  assert.equal(on.cuts.length, 1);
  assert.equal(on.cuts[0].kind, 'near');
  assert.equal(on.cuts[0].keepSeq, 11);
  results.push('PASS  近似重复默认不剪，nearEnabled 才剪');
}


// 11) 排序：候选按 seq 倒序（先剪最晚的，保住前缀）
{
  const body3 = 'same body line '.repeat(200);
  const events = [1, 2, 3, 4].map((seq) => ({ seq, type: 'tool/result', data: { message: { content: [{ type: 'text', text: body3 }] } } }));
  const plan = planDuplicatePrune({ events, minChars: 2000, maxRatio: 1, keepRecentRatio: 0, nearEnabled: false });
  assert.deepEqual(plan.cuts.map((c) => c.seq), [4, 3, 2]);
  results.push('PASS  候选按 seq 倒序，先剪最晚的');
}

// 12) 差异提取与冷却判断
{
  const diffs = diffTokens('timeout 1000 port 31181', 'timeout 2000 port 31181');
  assert.ok(diffs.includes('1000'));
  assert.ok(diffs.includes('2000'));
  assert.equal(canPruneNow(0, 1e12, 600000), true);
  assert.equal(canPruneNow(1e12 - 1000, 1e12, 600000), false);
  assert.equal(canPruneNow(1e12 - 700000, 1e12, 600000), true);
  results.push('PASS  差异提取与冷却判断');
}

// 13) 近似差异过大不剪
{
  const base = 'line '.repeat(600);
  const a = { seq: 21, type: 'tool/result', data: { message: { content: [{ type: 'text', text: base + ' 1 2 3 4 5 6 7 8 9' }] } } };
  const b = { seq: 22, type: 'tool/result', data: { message: { content: [{ type: 'text', text: base + ' 11 22 33 44 55 66 77 88 99' }] } } };
  const eventsMap = { 21: a, 22: b };
  const appended = [];
  const session = {
    id: 's',
    eventAt: (seq) => eventsMap[seq],
    deriveEventMessage: (event) => event.data.message,
    append: (type, data, opts) => appended.push({ type, data, opts }),
  };
  const out = applyDedupCuts({ session, cuts: [{ seq: 22, keepSeq: 21, kind: 'near', chars: 3000 }], nearMaxDiff: 3 });
  assert.equal(out.removed, 0);
  assert.equal(out.skippedDiff, 1);
  assert.equal(appended.length, 0);
  results.push('PASS  近似差异过大不剪');
}


// 14) analyze 可只看指定类型（触发只看工具输出）
{
  const body = 'u'.repeat(400);
  const events = [
    { seq: 1, type: 'user/message', data: { message: { content: [{ type: 'text', text: body }] } } },
    { seq: 2, type: 'user/message', data: { message: { content: [{ type: 'text', text: body }] } } },
    { seq: 3, type: 'tool/result', data: { message: { content: [{ type: 'text', text: 't'.repeat(400) }] } } },
    { seq: 4, type: 'tool/result', data: { message: { content: [{ type: 'text', text: 't'.repeat(400) }] } } },
  ];
  const all = analyze({ events, tokensOf: () => 100 });
  const onlyTools = analyze({ events, tokensOf: () => 100, types: ['tool/result'] });
  assert.ok(all.dupTokens > onlyTools.dupTokens);
  assert.equal(onlyTools.groups, 1);
  results.push('PASS  analyze 可按类型过滤（触发只看工具输出）');
}

console.log(results.join('\n'));
console.log(`\ndedup: ${results.length}/${results.length} pass`);

