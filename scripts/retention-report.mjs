#!/usr/bin/env node
/**
 * 归档过期报告（只读）：哪些归档已经超过保留期、没被卡片引用、不在白名单。
 *
 * 用法：
 *   node scripts/retention-report.mjs                    # 默认 90 天
 *   node scripts/retention-report.mjs --days 60 --json
 *
 * 只看不删；要退休跑 scripts/retention-apply.mjs（默认也要 --yes）。
 */
import path from 'node:path';
import fs from 'node:fs';
import { collectRetentionCandidates } from '../src/modules/fold/retention.js';

const argv = process.argv.slice(2);
const flag = (n, d) => {
  for (let i = 0; i < argv.length; i++) if (argv[i] === `--${n}`) return argv[i + 1] ?? d;
  return d;
};
const archiveRoot = flag('archiveRoot', 'A:\\tongwen\\self\\context');
const stateRoot = flag('stateRoot', 'A:\\dsh-home\\blackhole');
const days = Number(flag('days', '90')) || 90;
const json = argv.includes('--json');

const result = collectRetentionCandidates({
  archiveRoot,
  days,
  indexFiles: [path.join(archiveRoot, 'index.jsonl'), path.join(archiveRoot, 'index.v2.jsonl')],
  retiredManifest: path.join(stateRoot, 'state', 'retired.jsonl'),
});

const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
if (json) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`归档根 ${archiveRoot}`);
  console.log(`总计 ${result.totals.files} 个 / ${mb(result.totals.bytes)}；保留期 ${days} 天`);
  console.log(
    `跳过：未过期 ${result.skipped.recent} · 被卡片引用 ${result.skipped.referenced} · 旧卡片引用 ${result.skipped.referencedStale ?? 0} · 白名单 ${result.skipped.whitelisted} · 已退休 ${result.skipped.retired}`
  );
  console.log(`过期候选 ${result.candidates.length} 个 / ${mb(result.skipped.candidateBytes)}`);
  const byMonth = new Map();
  for (const c of result.candidates) {
    const m = byMonth.get(c.month) ?? { files: 0, bytes: 0 };
    m.files += 1;
    m.bytes += c.bytes;
    byMonth.set(c.month, m);
  }
  for (const [month, m] of [...byMonth].sort()) console.log(`  ${month}  ${m.files} 个 / ${mb(m.bytes)}`);
  for (const c of result.candidates.slice(0, 10)) {
    console.log(`  ${path.basename(path.dirname(c.src))}/${path.basename(c.src)}  ${mb(c.bytes)}  ${new Date(c.mtimeMs).toISOString().slice(0, 10)}`);
  }
  if (result.candidates.length > 10) console.log(`  ……还有 ${result.candidates.length - 10} 个`);
  console.log('\n（只读报告；要退休跑 scripts/retention-apply.mjs --yes，默认会先压进 tar.gz 再删）');
}
