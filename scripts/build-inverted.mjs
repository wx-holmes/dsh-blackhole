#!/usr/bin/env node
/**
 * 建冷库倒排索引（只写 .index/，不碰原始片）。
 *
 *   node scripts/build-inverted.mjs            # 建到默认冷库
 *   node scripts/build-inverted.mjs --root <dir>
 *
 * 建完打印：片数 / 词数 / (词,片) 对数 / 文件大小 / 耗时 / bin sha。
 */
import { ColdStore } from '../src/modules/coldstore/index.js';
import { buildInvertedIndex, loadInvertedIndex } from '../src/modules/coldstore/index.js';

const argv = process.argv.slice(2);
const flag = (name, dflt = '') => {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === `--${name}`) return argv[i + 1] ?? dflt;
    if (argv[i].startsWith(`--${name}=`)) return argv[i].slice(name.length + 3);
  }
  return dflt;
};
const root = flag('root') || process.env.BLACKHOLE_COLD_STORE || 'A:\\tongwen\\self\\context\\billion-context\\coldstore';

const store = new ColdStore({ root });
const rows = store.manifest();
console.log(`冷库：${root}`);
console.log(`片数 ${rows.length}，manifest ${store.manifestPath()}`);
const info = buildInvertedIndex(store);
console.log(`索引：${info.bin}`);
console.log(`元数据：${info.meta}`);
console.log(`片 ${info.nSlices} / 词 ${info.nTokens} / (词,片) 对 ${info.pairs} / ${(info.bytes / 1e6).toFixed(2)}MB / 建索引 ${info.buildMs}ms`);
const check = loadInvertedIndex(root);
console.log(check ? `回读 OK（bin sha ${check.meta.binSha}，avgLen ${check.meta.avgLen.toFixed(1)}）` : '回读失败');
