import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { worksetPath, writeWorkset } from '../src/modules/fold/index.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-workset-'));
const card = {
  cardId: 'bh_test',
  sid: 'session-test',
  date: '2026-12-01',
  range: [10, 20],
  title: '拆模块第一刀',
  src: 'A:\\archive\\10-20.md',
  summary: '目标：拆完 index-store',
  rationale: '因为先拆纯函数最安全',
  structure: ['A:\\dsh-plugins\\dsh-tongwen\\lib\\index-store.js'],
};
const file = writeWorkset({ archiveRoot: root, card });
assert.equal(file, worksetPath(root, card));
const text = fs.readFileSync(file, 'utf8');
assert.ok(text.includes('拆模块第一刀'));
assert.ok(text.includes('index-store.js'));
assert.ok(text.includes('因为先拆纯函数最安全'));
assert.ok(text.includes('10-20'));
console.log('PASS  工作集卡写到 archiveRoot/workset，含结构/决策/原文指针');

fs.rmSync(root, { recursive: true, force: true });
console.log('\nworkset: 1/1 pass');
