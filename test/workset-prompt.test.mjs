import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWorksetPrompt } from '../src/modules/fold/index.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-ws-prompt-'));
const dir = path.join(root, 'state', 'workset');
fs.mkdirSync(dir, { recursive: true });
const sid = 'session-test';
const file = path.join(dir, `${sid}.md`);
fs.writeFileSync(file, '# 上次折叠工作集\n- 结构：A\\x.js\n- 决策：先拆纯函数', 'utf8');

const prompt = createWorksetPrompt({ stateRoot: root });
const results = [];

const text = prompt({ agent: { session: { id: sid } } });
assert.ok(text.includes('结构：A\\x.js'));
results.push('PASS  有摘要文件时注入内容');

assert.equal(prompt({ agent: { session: { id: 'session-other' } } }), '');
results.push('PASS  别的会话/没折过 → 空串');

// 缓存：改内容 + mtime 变化后能重新读到
fs.writeFileSync(file, '# 新一次折叠\n- 结构：B\\y.js', 'utf8');
const fresh = prompt({ agent: { session: { id: sid } } });
assert.ok(fresh.includes('B\\y.js'));
results.push('PASS  文件更新后会重读');

// 截断
const big = createWorksetPrompt({ stateRoot: root, maxChars: 5 })({ agent: { session: { id: sid } } });
assert.ok(big.length <= 6 && big.endsWith('…'));
results.push('PASS  超长摘要按上限截断');

fs.rmSync(root, { recursive: true, force: true });
console.log(results.join('\n'));
console.log(`\nworkset-prompt: ${results.length}/${results.length} pass`);
