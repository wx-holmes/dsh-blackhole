#!/usr/bin/env node
/**
 * 归档退休（打包 + 墓碑 + 删原文）。
 *
 * 用法：
 *   node scripts/retention-apply.mjs                 # 只打印计划
 *   node scripts/retention-apply.mjs --yes           # 真退休（默认 60 天）
 *   node scripts/retention-apply.mjs --days 60 --yes
 *
 * 安全：候选 = 过期 + 没被卡片引用 + 不在白名单；先压进 <stateRoot>/retired/retired-YYYY-MM.tar.gz，
 * 写退休台账 state/retired.jsonl 与 compact.retired 事件，再删原文。
 */
import path from 'node:path';
import { collectRetentionCandidates, retireCandidates } from '../src/modules/fold/retention.js';
import { appendEvent } from '../src/modules/events/index.js';

const argv = process.argv.slice(2);
const flag = (n, d) => {
  for (let i = 0; i < argv.length; i++) if (argv[i] === `--${n}`) return argv[i + 1] ?? d;
  return d;
};
const archiveRoot = flag('archiveRoot', 'A:\\tongwen\\self\\context');
const stateRoot = flag('stateRoot', 'A:\\dsh-home\\blackhole');
const days = Number(flag('days', '60')) || 90;
const yes = argv.includes('--yes');
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;

const plan = collectRetentionCandidates({
  archiveRoot,
  days,
  indexFiles: [path.join(archiveRoot, 'index.jsonl'), path.join(archiveRoot, 'index.v2.jsonl')],
  retiredManifest: path.join(stateRoot, 'state', 'retired.jsonl'),
});

console.log(`候选 ${plan.candidates.length} 个 / ${mb(plan.skipped.candidateBytes)}（保留期 ${days} 天）`);
for (const c of plan.candidates.slice(0, 10)) console.log(`  ${c.src}  ${mb(c.bytes)}`);
if (plan.candidates.length > 10) console.log(`  ……还有 ${plan.candidates.length - 10} 个`);

if (!yes) {
  console.log('\n只是计划，没有删任何东西。确认后加 --yes 真退休。');
  process.exit(0);
}
if (plan.candidates.length === 0) {
  console.log('没有候选，什么也没做。');
  process.exit(0);
}

const result = await retireCandidates({
  candidates: plan.candidates,
  stateRoot,
  events: {
    append: (payload) => appendEvent(stateRoot, payload),
  },
});
console.log(`\n退休 ${result.retired} 个；打包 ${result.bundles.length} 个：`);
for (const b of result.bundles) console.log(`  ${b.file}  ${b.files} 个 / ${mb(b.bytes)}`);
console.log(`台账 ${path.join(stateRoot, 'state', 'retired.jsonl')}`);
