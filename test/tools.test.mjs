/**
 * 块工具单测（2026-12-02 重建）：6 个 spec 齐全、compress→restore 取回原文、
 * registerBlockTools 能挂到 scope 且可注销。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeBlockTools, registerBlockTools } from '../src/modules/api/index.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-tools-'));
const config = {
  stateRoot: path.join(root, 'state'),
  blocksRoot: path.join(root, 'blocks'),
  archiveRoot: path.join(root, 'archive'),
};
const out = [];

const tools = makeBlockTools(config);
const names = tools.map((t) => t.name).sort();
assert.deepEqual(names, [
  'bh_cards_search',
  'bh_compress',
  'bh_restore',
  'bh_restore_span',
  'bh_search',
  'bh_status',
]);
out.push('PASS  6 个工具名齐全');

const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
const body = '模块矩阵第一刀：把 src 按功能分模块。'.repeat(20);
const compressed = await byName.bh_compress.execute({ content: body, title: '测试块' });
assert.equal(compressed.ok, true);
assert.ok(compressed.id.startsWith('bhb_'));

const restored = await byName.bh_restore.execute({ id: compressed.id });
assert.equal(restored.ok, true);
assert.ok(restored.text.includes('模块矩阵第一刀'));
out.push('PASS  compress → restore 原文可回');

const searched = await byName.bh_search.execute({ query: '模块矩阵' });
assert.equal(searched.ok, true);
assert.ok(searched.hits.length >= 1);
out.push('PASS  search 能搜到刚压的块');

const status = await byName.bh_status.execute();
assert.equal(status.ok, true);
assert.equal(status.blocks, 1);
out.push('PASS  status 统计块数');

const registered = [];
const disposers = [];
const scope = {
  effect(fn) {
    disposers.push(fn());
  },
  tools: {
    register(spec) {
      registered.push(spec.name);
      return () => {};
    },
  },
};
const got = registerBlockTools(scope, config);
assert.equal(got.length, 6);
assert.equal(registered.length, 6);
assert.equal(typeof disposers[0], 'function');
out.push('PASS  registerBlockTools 注册 6 个且返回注销器');

fs.rmSync(root, { recursive: true, force: true });
console.log(out.join('\n'));
console.log(`\ntools: ${out.length}/${out.length} pass`);
