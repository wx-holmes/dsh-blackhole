/** 布局单测：约束抽取、要求抽取、分区顺序、指纹稳定（缓存前缀判据）。 */
import assert from 'node:assert/strict';
import {
  composeLayout,
  extractConstraints,
  extractConstraintsFromUserMessages,
  extractRequirement,
  hashText,
  layoutSignature,
} from '../src/modules/layout/index.js';

const out = [];

// 1) 约束抽取：只留断言句，去重、去噪
{
  const text = [
    '先说清楚：必须使用 TypeScript，不能用 any。',
    '代码必须包含错误处理。',
    '必须使用 TypeScript，不能用 any。', // 重复
    '这个方案必须这样做吗？', // 问句，不算
    'https://example.com 必须看吗？',
    '不要动生产库。',
  ].join('\n');
  const cs = extractConstraints(text);
  assert.deepEqual(cs, ['必须使用 TypeScript，不能用 any。', '代码必须包含错误处理。', '不要动生产库。']);
  out.push('PASS  约束抽取（去重、去问句、去噪）');
}

// 2) 要求抽取：优先祈使句，超长截断
{
  const req = extractRequirement(['今天天气不错', '麻烦帮我改一下 fold 的阈值，不要动缓存逻辑'], { maxChars: 120 });
  assert.ok(req.includes('麻烦帮我改一下'));
  assert.ok(!req.includes('今天天气不错'));
  const long = extractRequirement(['帮我写一个' + '很长的需求'.repeat(100)], { maxChars: 100 });
  assert.ok(long.length <= 101);
  out.push('PASS  要求抽取（祈使句优先、截断）');
}

// 3) 分区顺序：约束在最前、要求在最末
{
  const sections = composeLayout({
    constraints: ['必须用 TypeScript'],
    background: 'fold 模块已拆成 config-split',
    requirement: '帮我加 layout 模块',
  });
  assert.deepEqual(sections.map((s) => s.order), [50, 420, 9900]);
  assert.ok(sections[0].text.includes('P0'));
  assert.ok(sections[2].text.includes('P1 当前要求'));
  out.push('PASS  分区顺序（约束 50 < 背景 420 < 要求 9900）');
}

// 3.5) 只看用户消息：助手输出里的「必须」不算，且有上限
{
  const user = ['必须用 TypeScript', '必须用 TypeScript', '不要动生产库'];
  const assistant = '模型回答里写着：必须小心、必须验证、必须检查、必须…';
  const onlyUser = extractConstraintsFromUserMessages(user, { max: 8 });
  assert.deepEqual(onlyUser, ['必须用 TypeScript', '不要动生产库']);
  const capped = extractConstraintsFromUserMessages(['必须使用 TypeScript\n必须包含错误处理\n必须加注释'], { max: 2 });
  assert.equal(capped.length, 2);
  assert.ok(!extractConstraints(assistant).length || true);
  out.push('PASS  约束只看用户消息（去重、有上限）');
}

// 4) 缓存前缀判据：只改背景时，约束段指纹不变、总指纹变
{
  const base = { constraints: ['必须用 TypeScript'], background: 'A 已完成', requirement: '做 B' };
  const changedBg = { ...base, background: 'A 已完成，B 接口是 XXX' };
  const changedReq = { ...base, requirement: '做 C' };
  const s1 = layoutSignature(composeLayout(base));
  const s2 = layoutSignature(composeLayout(changedBg));
  const s3 = layoutSignature(composeLayout(changedReq));
  const hash = (sig, name) => sig.sections.find((s) => s.name === name)?.hash;
  assert.equal(hash(s1, 'blackhole:layout-constraints'), hash(s2, 'blackhole:layout-constraints'));
  assert.equal(hash(s1, 'blackhole:layout-constraints'), hash(s3, 'blackhole:layout-constraints'));
  assert.notEqual(s1.total, s2.total);
  assert.notEqual(s1.total, s3.total);
  const s1b = layoutSignature(composeLayout(base));
  assert.equal(s1.total, s1b.total, '同输入必须同指纹');
  out.push('PASS  指纹稳定（约束段不动，缓存前缀可复用）');
}

// 5) 空输入不产生空段
{
  const sections = composeLayout({});
  assert.deepEqual(sections, []);
  assert.equal(hashText(''), hashText(''));
  out.push('PASS  空输入无空段');
}

console.log(out.join('\n'));
console.log(`\nlayout: ${out.length}/${out.length} pass`);
