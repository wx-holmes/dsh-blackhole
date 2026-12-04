/**
 * 归档过期清理单测（2026-12-05）：
 * 候选=过期+没被卡片引用+不在白名单+未退休；退休先打包再删，台账与 tar.gz 可查。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  collectCardRefs,
  collectRetentionCandidates,
  retireCandidates,
} from '../src/modules/fold/index.js';

const out = [];
const dayMs = 86400000;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-retention-'));
const archiveRoot = path.join(tmp, 'context');
const stateRoot = path.join(tmp, 'state-root');
fs.mkdirSync(archiveRoot, { recursive: true });

const writeFile = (rel, text, ageDays) => {
  const full = path.join(archiveRoot, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text, 'utf8');
  const t = Date.now() - ageDays * dayMs;
  fs.utimesSync(full, new Date(t), new Date(t));
  return full;
};

const oldFree = writeFile('session-a/2026-01-01/1-2.md', '老文件内容 old-free', 100);
const oldRef = writeFile('session-a/2026-01-02/3-4.md', '被引用 old-ref', 100);
const fresh = writeFile('session-a/2026-12-01/5-6.md', '新文件 fresh', 1);
const whitelisted = writeFile('session-a/2026-01-03/7-8.md', '白名单 keep', 100);
const retiredFile = writeFile('session-a/2026-01-04/9-10.md', '已退休 old-retired', 100);

const index = path.join(archiveRoot, 'index.jsonl');
fs.writeFileSync(index, JSON.stringify({ cardId: 'bh_x', src: oldRef, date: new Date().toISOString().slice(0, 10) }) + '\n', 'utf8');
const retiredManifest = path.join(stateRoot, 'state', 'retired.jsonl');
fs.mkdirSync(path.dirname(retiredManifest), { recursive: true });
fs.writeFileSync(retiredManifest, JSON.stringify({ src: retiredFile, bundle: 'x.tar.gz', bytes: 10, at: '2026-12-01' }) + '\n', 'utf8');

// 1) 卡片引用收集
{
  const refs = collectCardRefs([index]);
  assert.equal(refs.size, 1);
  assert.ok(refs.has(path.resolve(oldRef).toLowerCase()));
  out.push('PASS  卡片引用收集');
}

// 2) 候选筛选
{
  const plan = collectRetentionCandidates({
    archiveRoot,
    days: 90,
    indexFiles: [index],
    whitelist: [path.join(archiveRoot, 'session-a/2026-01-03')],
    retiredManifest,
  });
  const srcs = plan.candidates.map((c) => c.src);
  assert.deepEqual(srcs, [oldFree]);
  assert.equal(plan.skipped.referenced, 1);
  assert.equal(plan.skipped.whitelisted, 1);
  assert.equal(plan.skipped.retired, 1);
  assert.equal(plan.skipped.recent, 1);
  out.push('PASS  候选=过期+未引用+非白名单+未退休');
}

// 3) 退休：打包、删原文、写台账
{
  const plan = collectRetentionCandidates({ archiveRoot, days: 90, indexFiles: [index], whitelist: [], retiredManifest });
  assert.ok(plan.candidates.length >= 1);
  const result = await retireCandidates({ candidates: plan.candidates, stateRoot });
  assert.equal(result.retired, plan.candidates.length);
  assert.equal(fs.existsSync(oldFree), false, '原文应已删除');
  assert.ok(result.bundles.length >= 1);
  const bundle = result.bundles[0].file;
  assert.ok(fs.existsSync(bundle), 'tar.gz 应存在');
  const rows = fs.readFileSync(retiredManifest, 'utf8').trim().split('\n');
  assert.equal(rows.length, 1 + plan.candidates.length, '台账行数 = 原有 + 新退休');
  const tar = zlib.gunzipSync(fs.readFileSync(bundle)).toString('utf8');
  assert.ok(tar.includes('old-free'), '压缩包里应能找到原文');
  out.push('PASS  退休先打包再删，台账与 tar.gz 可查');
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(out.join('\n'));
console.log(`\nretention: ${out.length}/${out.length} pass`);
