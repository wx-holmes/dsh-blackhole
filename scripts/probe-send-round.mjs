#!/usr/bin/env node
// 把某一轮题库发给该轮覆盖的所有时空（按题库里的 space 列去重）。
// 用法：node scripts/probe-send-round.mjs --round r3 [--go]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const NODE = 'A:\\ai\\node.exe';
const BANK = 'A:\\dsh-plugins\\dsh-blackhole\\scripts\\probe-bank.mjs';
const SAY = 'A:\\tools\\wormhole\\bin\\say.mjs';
const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith('--') && !a.startsWith('--=')) args[a.slice(2)] = process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[++i] : true;
}
const round = args.round;
if (!round) { console.error('缺 --round'); process.exit(1); }
const go = !!args.go;

const file = `A:\\tongwen\\logs\\视界实验\\探针题库\\${round}.jsonl`;
const spaces = [...new Set(fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l).space))];

let ok = 0;
for (const space of spaces) {
  const text = execFileSync(NODE, [BANK, '--emit', round, '--space', space], { encoding: 'utf8' }).trim();
  if (!go) { console.log(`[干跑] ${space}: ${text.length} 字`); continue; }
  try {
    const out = execFileSync(NODE, [SAY, '--to', space, '--text', text, '--talk'], { encoding: 'utf8' }).trim();
    ok++;
    console.log(`✓ ${space}`);
  } catch (e) {
    console.log(`✗ ${space}: ${String(e.message).split('\n')[0].slice(0, 80)}`);
  }
}
console.log(`\n${round}：${go ? `发出 ${ok}/${spaces.length}` : `干跑 ${spaces.length} 个时空`}`);
