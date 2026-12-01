/**
 * 冷库倒排索引（2026-11-11 03:4x，主人批的「倒排开干」）。
 *
 * 为什么要它：searchSpans 每次 query 把 182 片（63.5M 字）全扫一遍，p50 540ms。
 * 建一份「2-gram / 英文词 → 片」的倒排，query 只扫候选片，目标 p50 < 100ms。
 *
 * 铁律（主人 03:30 批的四条里第①条）：
 *   只新增文件，不碰冷库原始片、也不改 manifest——索引坏了删掉就回到老路。
 *   所以这里只读 ColdStore，写的全在 `<root>/.index/` 下。
 *
 * 口径必须和 searchSpans 逐位对齐，否则评测数对不上（三同验收）：
 *   · 词：中文 2-gram（逐位滑，可重叠）、英文/数字整段（保留原大小写，因为老路径也是大小写敏感）
 *   · 每片 tf = 词在该片出现次数；df = 含该词的片数；docLen = 片剥注入后的字符数
 *   · 停用词、BM25(k1=1.2,b=0.75)、coverage、raw*10、normalized 全部照抄老公式
 *   · 老路径会对「单字中文查询」直接匹配单字；索引没有单字 → 这类查询回退老路径
 *
 * 格式（inv-v1.bin，小端）：
 *   magic "BHINV001" | u32 nSlices | u32 nTokens
 *   slice 表：nSlices × (u32 docLen, u32 seqFrom, u32 seqTo)
 *   token 哈希表：nTokens × u32（升序，FNV-1a 32bit）
 *   token 偏移表：(nTokens+1) × u32，指向 postings 区
 *   postings：每 token 内为 varint(sliceDelta) + varint(tf) 交替
 * 元数据（inv-v1.meta.json）：manifest 签名、slices 的 file/session、avgLen 等
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const MAGIC = 'BHINV001';
export const VERSION = 1;

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** FNV-1a 32bit（对 UTF-8 字节）。 */
export function hashToken(token) {
  const buf = Buffer.from(token, 'utf8');
  let h = 0x811c9dc5;
  for (let i = 0; i < buf.length; i++) {
    h ^= buf[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

const isCjk = (code) => code >= 0x3400 && code <= 0x9fff;
const isAsciiWord = (code) =>
  (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);

/** 切片文本 → Map<token, tf>，口径对齐 tokenizeQuery 的匹配方式。
 *  2026-11-11 03:5x：中文单字也收进索引——「看 SnowLuma 源码」这种 query 会切出独立单字「看」，
 *  老路径按单字匹配；索引里没有单字就只能回退全扫，p95 直接飙到 500ms。单字对是对数可控（.5 万词 × 182 片）。
 */
export function tokensOfSlice(text) {
  const counts = new Map();
  const n = text.length;
  for (let i = 0; i < n; i++) {
    const c = text.charCodeAt(i);
    if (isCjk(c)) {
      const ch = text[i];
      counts.set(ch, (counts.get(ch) ?? 0) + 1);
      if (i + 1 < n && isCjk(text.charCodeAt(i + 1))) {
        const t = text.slice(i, i + 2);
        counts.set(t, (counts.get(t) ?? 0) + 1);
      }
    } else if (isAsciiWord(c)) {
      let j = i;
      while (j < n && isAsciiWord(text.charCodeAt(j))) j++;
      if (j - i >= 2) {
        const t = text.slice(i, j);
        counts.set(t, (counts.get(t) ?? 0) + 1);
      }
      i = j - 1;
    }
  }
  return counts;
}

export const varint = (buf, n) => {
  let v = n >>> 0;
  while (v >= 0x80) {
    buf.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  buf.push(v);
};

export function indexPaths(root) {
  const dir = path.join(root, '.index');
  return { dir, bin: path.join(dir, 'inv-v1.bin'), meta: path.join(dir, 'inv-v1.meta.json') };
}

/**
 * 建索引：只写 .index/ 下的新文件，原始片一个字节都不碰。
 * @returns {{bin:string, meta:string, nSlices:number, nTokens:number, pairs:number, bytes:number, buildMs:number}}
 */
export function buildInvertedIndex(store, { strip = true, outRoot = null } = {}) {
  const started = Date.now();
  const root = outRoot || store.root;
  const rows = store.manifest();
  const corpus = store.corpus(strip);

  const slices = [];
  const docLen = [];
  const postings = new Map(); // token -> [[sliceIdx, tf], ...]
  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx];
    const span = corpus.idx[row.file];
    if (!span) continue;
    const text = corpus.text.slice(span[0], span[0] + span[1]);
    slices.push({ file: row.file, session: row.session, seqFrom: row.seqFrom, seqTo: row.seqTo });
    docLen.push(text.length);
    const counts = tokensOfSlice(text);
    for (const [token, tf] of counts) {
      let list = postings.get(token);
      if (!list) {
        list = [];
        postings.set(token, list);
      }
      list.push([slices.length - 1, tf]);
    }
  }

  const tokens = [...postings.keys()];
  // 哈希表必须按哈希升序，查询侧才能二分；token 本身不落盘（省 6MB），碰撞概率 2^32 下可忽略
  const hashed = tokens.map((t) => [hashToken(t), t]).sort((a, b) => a[0] - b[0]);
  const hashes = new Uint32Array(hashed.length);
  const offsets = new Uint32Array(hashed.length + 1);
  const post = [];
  for (let i = 0; i < hashed.length; i++) {
    hashes[i] = hashed[i][0];
    offsets[i] = post.length;
    const list = postings.get(hashed[i][1]);
    let prev = -1;
    for (const [sliceIdx, tf] of list) {
      varint(post, sliceIdx - prev - 1);
      varint(post, tf);
      prev = sliceIdx;
    }
  }
  offsets[hashed.length] = post.length;

  const headLen = 16 + slices.length * 12 + hashes.length * 4 + offsets.length * 4;
  const buf = Buffer.allocUnsafe(headLen + post.length);
  buf.write(MAGIC, 0, 'latin1');
  buf.writeUInt32LE(slices.length, 8);
  buf.writeUInt32LE(tokens.length, 12);
  let at = 16;
  for (let i = 0; i < slices.length; i++) {
    buf.writeUInt32LE(docLen[i], at);
    buf.writeUInt32LE(slices[i].seqFrom >>> 0, at + 4);
    buf.writeUInt32LE(slices[i].seqTo >>> 0, at + 8);
    at += 12;
  }
  Buffer.from(hashes.buffer, hashes.byteOffset, hashes.byteLength).copy(buf, at);
  at += hashes.length * 4;
  Buffer.from(offsets.buffer, offsets.byteOffset, offsets.byteLength).copy(buf, at);
  at += offsets.length * 4;
  Buffer.from(post).copy(buf, at);

  const { dir, bin, meta } = indexPaths(root);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(bin, buf);
  const manifestFile = store.manifestPath();
  const manifestSha = fs.existsSync(manifestFile) ? sha256(fs.readFileSync(manifestFile)).slice(0, 16) : '';
  const metaObj = {
    version: VERSION,
    builtAt: new Date().toISOString(),
    strip,
    manifestSha,
    nSlices: slices.length,
    nTokens: tokens.length,
    pairs: [...postings.values()].reduce((n, l) => n + l.length, 0),
    avgLen: docLen.reduce((n, x) => n + x, 0) / Math.max(1, docLen.length),
    binBytes: buf.length,
    binSha: sha256(buf).slice(0, 16),
    // 只留片段定位需要的字段；token 串不存（查询侧重新算哈希）
    slices,
  };
  fs.writeFileSync(meta, JSON.stringify(metaObj));
  return {
    bin,
    meta,
    nSlices: slices.length,
    nTokens: tokens.length,
    pairs: metaObj.pairs,
    bytes: buf.length,
    buildMs: Date.now() - started,
  };
}

