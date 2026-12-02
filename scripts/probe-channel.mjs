#!/usr/bin/env node
/**
 * 通道自检（主体：虫洞站台）——给「剩下的时空」各发一条，测能不能投到、多久回。
 *
 *   node scripts/probe-channel.mjs            # 干跑
 *   node scripts/probe-channel.mjs --go       # 真发
 *
 * 为什么单做一轮：主人要的「越多越好」有两层意思——
 *   ① 信息密度要覆盖更多时空（各自上下文不同，题得分开出，见 r3）
 *   ② 顺便把虫洞通道对「所有登记时空」的投递能力跑一遍
 * 这轮只做 ②：题面自带答案（问它自己是谁），答错是记性问题，答不出是通道问题。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const NODE = 'A:\\ai\\node.exe';
const SAY = 'A:\\tools\\wormhole\\bin\\say.mjs';
const LOG = 'A:\\tongwen\\logs\\视界实验\\通道自检.md';

const SPACES = ['清醒者', '韵柚', 'sur管理', '触手', '感官', '记忆'];

const TEXT = [
  '【通道自检 · 黑洞】三句，凭这条消息本身答，别翻文件：',
  '1. 你在名册里叫什么？',
  '2. 你现在在哪个工作区？',
  '3. 陷阱：这条消息一共问了几道题？',
  '答完回黑洞。',
].join('\n');

const GO = process.argv.includes('--go');
let ok = 0;
const rows = [];
for (const space of SPACES) {
  if (!GO) {
    rows.push(`| — | ${space} | 干跑 | — |`);
    continue;
  }
  const t0 = Date.now();
  try {
    const out = execFileSync(NODE, [SAY, '--to', space, '--text', TEXT, '--talk'], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }).trim();
    const ms = Date.now() - t0;
    ok++;
    rows.push(`| ${new Date(Date.now() + 8 * 3600e3).toISOString().slice(11, 19)} | ${space} | ✓ | ${ms}ms |`);
    console.log(`✓ ${space} ${ms}ms ${out.split('\n').pop()?.slice(0, 80)}`);
  } catch (e) {
    const ms = Date.now() - t0;
    rows.push(`| ${new Date(Date.now() + 8 * 3600e3).toISOString().slice(11, 19)} | ${space} | ✗ | ${ms}ms（${String(e.message).slice(0, 60)}） |`);
    console.log(`✗ ${space} ${ms}ms ${String(e.message).slice(0, 100)}`);
  }
}

if (GO) {
  const header = fs.existsSync(LOG) ? '' : '# 视界探针 · 通道自检\n\n| 时间 | 时空 | 投递 | 耗时 |\n| --- | --- | --- | --- |\n';
  fs.mkdirSync('A:\\tongwen\\logs\\视界实验', { recursive: true });
  if (header) fs.writeFileSync(LOG, header);
  fs.appendFileSync(LOG, rows.join('\n') + '\n');
  console.log(`\n通道自检：发出 ${ok}/${SPACES.length}；台账 ${LOG}`);
} else {
  console.log(`干跑：${SPACES.length} 个时空；加 --go 才真发`);
}
