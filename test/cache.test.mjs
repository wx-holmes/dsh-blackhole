/** 命中顾问单测：公共前缀、剪枝顺序、摘要位置。 */
import assert from 'node:assert/strict';
import { compareCutOrder, compareFoldStarts, hitRatioAfterChange, planFoldWindow, sharedPrefix } from '../src/modules/cache/index.js';

const out = [];

// 1) 公共前缀
{
  assert.equal(sharedPrefix('abcdef', 'abcxyz'), 3);
  assert.equal(sharedPrefix('', 'abc'), 0);
  assert.equal(sharedPrefix('same', 'same'), 4);
  out.push('PASS  公共前缀计算');
}

// 2) 命中占比：改动越靠后越高
{
  const before = 'x'.repeat(1000) + 'END';
  const afterNoChange = before;
  assert.equal(hitRatioAfterChange(before, afterNoChange), 1);
  const afterMid = 'x'.repeat(500) + '[cut]' + 'x'.repeat(500) + 'END';
  const afterLate = 'x'.repeat(999) + '[cut]' + 'END';
  assert.ok(hitRatioAfterChange(before, afterLate) > hitRatioAfterChange(before, afterMid));
  out.push('PASS  改动越靠后命中越高');
}

// 3) 预算有限时，剪最晚的一批命中更高
{
  const events = [
    { seq: 1, text: 'A'.repeat(300) },
    { seq: 2, text: 'B'.repeat(300) },
    { seq: 3, text: 'C'.repeat(300) },
    { seq: 4, text: 'D'.repeat(300) },
    { seq: 5, text: 'E'.repeat(300) },
    { seq: 6, text: 'F'.repeat(300) },
  ];
  const r = compareCutOrder(events, [2, 4, 6], 2);
  assert.ok(r.desc.ratio > r.asc.ratio);
  out.push('PASS  预算有限时先剪最晚的，命中更高');
}

// 4) 折叠起点越晚，公共前缀越长
{
  const before = 'y'.repeat(3000);
  const rows = compareFoldStarts(before, [{ start: 300, end: 800 }, { start: 2000, end: 2500 }]);
  assert.ok(rows[1].ratio > rows[0].ratio);
  out.push('PASS  折叠起点越晚，命中越高');
}


// 5) 折叠窗口顾问：确定性、先保尾部、起点尽量晚
{
  const events = [
    { seq: 1, tokens: 100 },
    { seq: 2, tokens: 100 },
    { seq: 3, tokens: 100 },
    { seq: 4, tokens: 100 },
  ];
  const plan = planFoldWindow(events, { retainTokens: 150, maxFoldTokens: 1000, minEvents: 2 });
  assert.equal(plan.skipped, false);
  assert.equal(plan.start, 1);
  assert.equal(plan.end, 3);
  assert.equal(plan.tokens, 300);
  const again = planFoldWindow(events, { retainTokens: 150, maxFoldTokens: 1000, minEvents: 2 });
  assert.deepEqual(again, plan, '同输入必须同结果');
  out.push('PASS  折叠窗口确定性且起点尽量晚');
}

// 6) 事件太少 / 不需要折叠
{
  const few = planFoldWindow([{ seq: 1, tokens: 10 }], { retainTokens: 0 });
  assert.equal(few.skipped, true);
  const keepAll = planFoldWindow([{ seq: 1, tokens: 100 }, { seq: 2, tokens: 100 }], { retainTokens: 1000 });
  assert.equal(keepAll.skipped, true);
  out.push('PASS  太少/全保留时跳过');
}

console.log(out.join('\n'));
console.log(`\ncache: ${out.length}/${out.length} pass`);
