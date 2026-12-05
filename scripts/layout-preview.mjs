#!/usr/bin/env node
/**
 * 布局预览（只读）：从一段对话文本里抽约束、拼分区、打印指纹和体积。
 *
 * 用法：
 *   node scripts/layout-preview.mjs --text-file A:\path\chat.txt
 *   node scripts/layout-preview.mjs --text "必须用 TypeScript..." --requirement "帮我改..."
 *   node scripts/layout-preview.mjs --text-file chat.txt --json
 *
 * 想验证缓存前缀稳不稳：同一份输入跑两次，看 total 指纹是否一致。
 */
import fs from 'node:fs';
import { composeLayout, extractConstraints, extractRequirement, layoutSignature } from '../src/modules/layout/index.js';

const argv = process.argv.slice(2);
const flag = (n, d) => {
  for (let i = 0; i < argv.length; i++) if (argv[i] === `--${n}`) return argv[i + 1] ?? d;
  return d;
};
const text = flag('text-file') ? fs.readFileSync(flag('text-file'), 'utf8') : String(flag('text', '') ?? '');
const reqArg = String(flag('requirement', '') ?? '');
const background = String(flag('background', '') ?? '');
const json = argv.includes('--json');
if (!text) {
  console.error('用法: --text-file <文件> 或 --text "<对话文本>"');
  process.exit(2);
}

const constraints = extractConstraints(text);
const requirement = reqArg || extractRequirement([text]);
const sections = composeLayout({ constraints, background, requirement });
const sig = layoutSignature(sections);
const tokens = (s) => Math.ceil(s.length / 2.2);

if (json) {
  console.log(JSON.stringify({ sections, sig, constraints, requirement }, null, 2));
} else {
  for (const s of sections) {
    console.log(`=== ${s.name} (order ${s.order}) — ${s.text.length} 字 ≈ ${tokens(s.text)} tok — hash ${sig.sections.find((x) => x.name === s.name)?.hash}`);
    console.log(s.text.slice(0, 400));
    if (s.text.length > 400) console.log('……');
  }
  console.log(`\n约束 ${constraints.length} 条；要求 ${requirement.length} 字；总指纹 ${sig.total}`);
  console.log('同一份输入再跑一次，total 应完全一致（这是缓存前缀稳定性的判据）。');
}
