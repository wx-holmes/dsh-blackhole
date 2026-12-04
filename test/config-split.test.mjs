/**
 * 配置拆分单测（2026-12-05 事故回归）：
 * 新增配置键必须被黑洞吃掉，绝不能漏给 BasicCompactionEngine，
 * 否则父类 validateKeys 抛 unknown key，而 ctx.plugin 延迟实例化会把错误吞掉。
 */
import assert from 'node:assert/strict';
import { buildBaseConfig, parentConfigKeys } from '../src/modules/fold/config-split.js';

const out = [];

// 1) 父类 schema 可用时，只交出父类认识的键
{
  const Base = { Config: { dict: { thresholdRatio: {}, retainRatio: {}, compactionRetries: {} } } };
  const keys = parentConfigKeys(Base);
  assert.ok(keys instanceof Set && keys.size === 3, '应拿到父类键表');
  const { baseConfig, dropped } = buildBaseConfig(
    { thresholdRatio: 0.6, retainRatio: 0.15, compactionRetries: 4, cremate: { enabled: true }, dedup: {}, archiveRoot: 'A:\\x' },
    { Base }
  );
  assert.deepEqual(Object.keys(baseConfig).sort(), ['compactionRetries', 'retainRatio', 'thresholdRatio']);
  assert.ok(dropped.includes('cremate'));
  assert.ok(dropped.includes('dedup'));
  out.push('PASS  父类 schema 可用：cremate/dedup 不传给父类');
}

// 2) 父类 schema 拿不到时退回黑名单
{
  const BlackholeOnlyKeys = new Set(['cremate', 'dedup', 'archiveRoot']);
  const { baseConfig, parentKeys, dropped } = buildBaseConfig(
    { thresholdRatio: 0.6, cremate: {}, dedup: {}, archiveRoot: 'A:\\x' },
    { Base: {}, BlackholeOnlyKeys }
  );
  assert.equal(parentKeys, null);
  assert.deepEqual(Object.keys(baseConfig), ['thresholdRatio']);
  assert.deepEqual(dropped.sort(), ['archiveRoot', 'cremate', 'dedup']);
  out.push('PASS  schema 缺失：退回黑名单过滤');
}

// 3) 新增未知键不会漏：schema 模式下一切不在父类键表的键都被留下
{
  const Base = { Config: { dict: { thresholdRatio: {} } } };
  const { baseConfig, dropped } = buildBaseConfig(
    { thresholdRatio: 0.6, someFutureKey: 1, anotherKey: { a: 1 } },
    { Base }
  );
  assert.deepEqual(Object.keys(baseConfig), ['thresholdRatio']);
  assert.ok(dropped.includes('someFutureKey') && dropped.includes('anotherKey'));
  out.push('PASS  将来新增的键默认不外泄');
}

// 4) Base.Config 形状异常时不炸
{
  assert.equal(parentConfigKeys(null), null);
  assert.equal(parentConfigKeys({ Config: null }), null);
  assert.equal(parentConfigKeys({ Config: { dict: {} } }), null);
  out.push('PASS  Base 形状异常时安全退回');
}

console.log(out.join('\n'));
console.log(`\nconfig-split: ${out.length}/${out.length} pass`);
