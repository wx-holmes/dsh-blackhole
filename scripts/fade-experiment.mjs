#!/usr/bin/env node
/**
 * 淡化参数离线实验（2026-12-02）：量「先剪后折」在不同 budget 下能省多少。
 *
 * 口径：
 *   - 每个归档 = 一次折叠的区间；只对 tool/result 的文本块做 fadeContent
 *   - 省下的字符 = 原文长度 - 剪后长度；记录块数与被剪折数
 *   - 注意：线上还有 fadeMinSpanTokens（整段 ≥6 万 token 才剪），这里不设门槛，属上界
 */
import fs from 'node:fs';
import path from 'node:path';
import { fadeContent } from '../src/modules/fold/index.js';

const ROOT = 'A:\\tongwen\\self\\context';

function listArchives() {
  const out = [];
  for (const entry of fs.readdirSync(ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('session-')) continue;
    const dir = path.join(ROOT, entry.name);
    for (const date of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!date.isDirectory()) continue;
      for (const file of fs.readdirSync(path.join(dir, date.name), { withFileTypes: true })) {
        if (file.isFile() && file.name.endsWith('.md')) out.push(path.join(dir, date.name, file.name));
      }
    }
  }
  return out.sort();
}

function parseArchive(text) {
  const body = text.replace(/^---[\s\S]*?\n---\n/, '');
  const events = [];
  const re = /^## \[(\d+)\] ([^\r\n]+)\r?\n([\s\S]*?)(?=^## \[|\z)/gm;
  for (const m of body.matchAll(re)) {
    events.push({ seq: Number(m[1]), type: m[2].trim(), text: m[3] });
  }
  return events;
}

const configs = [
  { name: '现行 8192/4096/1024', thresholdChars: 8192, headChars: 4096, tailChars: 1024 },
  { name: 'A 8192/2048/512', thresholdChars: 8192, headChars: 2048, tailChars: 512 },
  { name: 'B 4096/2048/512', thresholdChars: 4096, headChars: 2048, tailChars: 512 },
  { name: 'C 4096/1024/256', thresholdChars: 4096, headChars: 1024, tailChars: 256 },
];
const stats = Object.fromEntries(configs.map((c) => [c.name, { folds: 0, blocks: 0, saved: 0, after: 0 }]));
let files = 0;
let toolChars = 0;
let toolBlocks = 0;

for (const file of listArchives()) {
  let events;
  try {
    events = parseArchive(fs.readFileSync(file, 'utf8'));
  } catch {
    continue;
  }
  if (!events.length) continue;
  files += 1;
  for (const e of events) {
    if (e.type === 'tool/result') {
      toolChars += e.text.length;
      toolBlocks += 1;
    }
  }
  for (const c of configs) {
    let saved = 0;
    let blocks = 0;
    for (const e of events) {
      if (e.type !== 'tool/result') continue;
      const blocksIn = [{ type: 'text', text: e.text }];
      const out = fadeContent(blocksIn, c);
      if (!out) continue;
      const after = out.reduce((n, b) => n + (b.type === 'text' ? b.text.length : 0), 0);
      saved += e.text.length - after;
      blocks += 1;
    }
    if (blocks) {
      stats[c.name].folds += 1;
      stats[c.name].blocks += blocks;
      stats[c.name].saved += saved;
      stats[c.name].after += saved;
    }
  }
}

console.log(`归档 ${files} 个；tool/result ${toolBlocks} 块 / ${(toolChars / 1e6).toFixed(1)}M 字符`);
console.log('');
for (const c of configs) {
  const s = stats[c.name];
  const pctTool = toolChars ? ((s.saved / toolChars) * 100).toFixed(1) : '0';
  const perFold = s.folds ? Math.round(s.saved / s.folds) : 0;
  console.log(
    `${c.name.padEnd(22)} 有剪 ${String(s.folds).padStart(3)} 折 / ${String(s.blocks).padStart(5)} 块 / 省 ${(s.saved / 1e6).toFixed(1)}M 字符（占工具输出 ${pctTool}%，有剪时均 ${perFold}/折）`
  );
}
