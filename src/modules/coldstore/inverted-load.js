// coldstore/inverted-load：读回倒排索引
import fs from 'node:fs';
import { indexPaths, VERSION } from './inverted-build.js';

export function loadInvertedIndex(root) {
  const { bin, meta } = indexPaths(root);
  if (!fs.existsSync(bin) || !fs.existsSync(meta)) return null;
  const metaObj = JSON.parse(fs.readFileSync(meta, 'utf8'));
  if (metaObj.version !== VERSION) return null;
  const buf = fs.readFileSync(bin);
  if (buf.readUInt32LE(8) !== metaObj.nSlices) return null;
  const nSlices = metaObj.nSlices;
  const nTokens = buf.readUInt32LE(12);
  const postBase = 16 + nSlices * 12 + nTokens * 4 + (nTokens + 1) * 4;
  return {
    meta: metaObj,
    nSlices,
    nTokens,
    get docLen() {
      return (i) => buf.readUInt32LE(16 + i * 12);
    },
    _buf: buf,
    _hashBase: 16 + nSlices * 12,
    _offBase: 16 + nSlices * 12 + nTokens * 4,
    _postBase: postBase,
  };
}

/**
 * 用倒排做检索：语义与 ColdStore.searchSpans 对齐（见文件头口径）。
 * 返回结构照抄 searchSpans，另带 indexed:true。
 */
