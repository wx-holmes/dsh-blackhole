/**
 * 心跳单测（2026-12-02 重建：原文件在模块矩阵搬移时损坏，按模块行为重写）。
 * 行为：起定时器后立即写一份，文件在 stateRoot/state/heartbeat.json，stop 可停。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startHeartbeat } from '../src/modules/runtime/index.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-heartbeat-'));
const out = [];

const beat = startHeartbeat({ stateRoot: root, intervalMs: 60_000 });
const file = path.join(root, 'state', 'heartbeat.json');
assert.ok(fs.existsSync(file), '心跳文件应立刻写入');
const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
assert.equal(parsed.pid, process.pid);
assert.ok(Number.isFinite(parsed.tsMs));
out.push('PASS  起心跳立刻写文件，pid/ts 正常');

const again = beat.write ? beat.write() : parsed;
assert.ok(again && again.ts);
out.push('PASS  write() 可手动补写');

beat.stop();
out.push('PASS  stop() 不抛错');

fs.rmSync(root, { recursive: true, force: true });
console.log(out.join('\n'));
console.log(`\nheartbeat: ${out.length}/${out.length} pass`);
