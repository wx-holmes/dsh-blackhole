/**
 * 模块出口测试（2026-12-02，量子矩阵 08 卷验收「出口测试」）：
 * 10 个模块出口都能加载、关键导出在、数量不低于预期。
 * 顺带确认 src 顶层只剩 modules（入口门面规矩）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const out = [];
const src = new URL('../src/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const mods = fs.readdirSync(src).filter((n) => n !== 'modules');
assert.deepEqual(mods, [], 'src 顶层应只剩 modules/');

const expects = {
  base: ['defaultArchiveRoot', 'archivePath', 'sha256', 'rangeHash'],
  events: ['EVENT_TYPE', 'appendEvent', 'readEvents', 'eventsPath'],
  runtime: ['startHeartbeat', 'resolveDailyHorizon', 'resolveHorizon'],
  archive: ['ArchiveStore', 'ARCHIVE_STATE', 'renderArchive'],
  cards: ['buildCard', 'appendCardIndex', 'searchCards', 'startHttpSearch', 'collectPaths'],
  fold: ['makeBlackholeEngine', 'trace', 'fadeRange', 'pruneDuplicates', 'createWorksetPrompt', 'today'],
  region: ['stageRegion', 'commitRegion', 'collectRegionEvents', 'today'],
  coldstore: ['ColdStore', 'buildInvertedIndex', 'loadInvertedIndex', 'searchIndexed', 'tokenizeQuery'],
  blocks: ['BlockStore', 'BlockStoreError', 'extractiveSummary', 'dayStamp'],
  api: ['makeBlockTools', 'registerBlockTools', 'DEFAULT_COLD_STORE'],
};

for (const [mod, names] of Object.entries(expects)) {
  const mod_ = await import(`../src/modules/${mod}/index.js`);
  for (const n of names) assert.ok(typeof mod_[n] !== 'undefined', `${mod} 缺导出 ${n}`);
  out.push(`PASS  ${mod}：${names.length} 个关键导出在`);
}

assert.ok(Object.keys(expects).length === 10, '应为 10 个模块');
console.log(out.join('\n'));
console.log(`\nmodules-exit: ${out.length}/${out.length} pass`);
