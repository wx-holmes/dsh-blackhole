#!/usr/bin/env node
/**
 * 返工记录（2026-12-02）：察觉到「因为淡化/折叠看不到内容又重做了一次」，就记一条。
 *
 * 用法：
 *   node scripts/rework-note.mjs "因为丢掉了中段，重跑了 pwsh 查网关"
 *   node scripts/rework-note.mjs --session e804cd5a --seq 3987 "重读了同一文件"
 *
 * 落盘：<stateRoot>/state/rework-log.jsonl
 * 判据（主人 2026-12-02 定）：24 小时内 >3 条，就把 fadeMinChars 退回 8192
 */
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const FLAGS = new Set(['session', 'seq', 'stateRoot']);
const flag = (n, d) => {
  for (let i = 0; i < argv.length; i++) if (argv[i] === `--${n}`) return argv[i + 1] ?? d;
  return d;
};
const STATE_ROOT = flag('stateRoot', 'A:\\dsh-home\\blackhole');
const positional = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith('--')) {
    if (FLAGS.has(a.slice(2))) i += 1;
    continue;
  }
  positional.push(a);
}
const note = positional.join(' ').trim();

if (!note) {
  console.error('用法：node scripts/rework-note.mjs [--session X] [--seq N] "一句话说明"');
  process.exit(2);
}

const file = path.join(STATE_ROOT, 'state', 'rework-log.jsonl');
fs.mkdirSync(path.dirname(file), { recursive: true });
const row = {
  ts: new Date().toISOString(),
  session: flag('session', '') || null,
  seq: Number(flag('seq', '0')) || null,
  note,
};
fs.appendFileSync(file, `${JSON.stringify(row)}\n`, 'utf8');
console.log(`已记：${file}`);
