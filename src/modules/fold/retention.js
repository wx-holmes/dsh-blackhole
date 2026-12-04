// fold/retention：归档过期清理。候选 = 过期 + 没被卡片引用 + 不在白名单 + 未退休。
// 退休顺序：压进 <stateRoot>/retired/retired-YYYY-MM.tar.gz → 写 state/retired.jsonl
// → 删原文；report 模式只算不删，apply 必须显式 --yes（2026-12-05 主人批）。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const DEFAULT_WHITELIST = ['A:\\tongwen\\handoff', 'A:\\tongwen\\self\\日档', 'A:\\tongwen\\self\\手册'];

const norm = (p) => path.resolve(String(p ?? '')).toLowerCase();

/** 从卡片索引里收集被引用的归档路径 → 卡片日期（YYYY-MM-DD，没有就空串）。 */
export function collectCardRefs(indexFiles = []) {
  const refs = new Map();
  for (const file of indexFiles) {
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const card = JSON.parse(line);
        if (typeof card?.src === 'string' && card.src) refs.set(norm(card.src), String(card.date ?? ''));
      } catch {
        /* 坏行跳过 */
      }
    }
  }
  return refs;
}

/** 读已退休台账（每行 {src, bundle, bytes, at}）。 */
export function readRetiredManifest(file) {
  const retired = new Map();
  if (!file || !fs.existsSync(file)) return retired;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (row?.src) retired.set(norm(row.src), row);
    } catch {
      /* 坏行跳过 */
    }
  }
  return retired;
}

/**
 * 扫描归档，算过期候选。
 * @returns {{ totals, candidates, skipped }}
 */
export function collectRetentionCandidates({
  archiveRoot,
  indexFiles = [],
  days = 60,
  whitelist = DEFAULT_WHITELIST,
  retiredManifest = null,
  now = Date.now(),
} = {}) {
  const root = String(archiveRoot ?? '');
  const refs = collectCardRefs(indexFiles);
  const retired = readRetiredManifest(retiredManifest);
  const white = whitelist.map(norm);
  const cutoffMs = now - Number(days) * 86400000;
  const totals = { files: 0, bytes: 0 };
  const candidates = [];
  const skipped = { recent: 0, referenced: 0, referencedStale: 0, whitelisted: 0, retired: 0, notMarkdown: 0 };

  const walk = (dir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'retired' || entry.name === 'billion-context') continue;
        walk(full);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith('.md')) {
        skipped.notMarkdown += 1;
        continue;
      }
      // 只处理会话归档（session-*/日期/*.md）；根目录 README、索引不是归档
      if (!full.includes(`${path.sep}session-`)) {
        skipped.notMarkdown += 1;
        continue;
      }
      let stat;
      try {
        stat = fs.statSync(full);
      } catch {
        continue;
      }
      totals.files += 1;
      totals.bytes += stat.size;
      const key = norm(full);
      if (retired.has(key)) {
        skipped.retired += 1;
        continue;
      }
      if (white.some((w) => key.startsWith(w))) {
        skipped.whitelisted += 1;
        continue;
      }
      const cardDate = refs.get(key);
      if (cardDate !== undefined) {
        // 卡片本身还在保留期内 → 保护；卡片也老了 → 这篇归档和卡一起该退休
        const cardMs = cardDate ? Date.parse(cardDate) : Number.NaN;
        if (!Number.isFinite(cardMs) || cardMs > cutoffMs) {
          skipped.referenced += 1;
          continue;
        }
        skipped.referencedStale += 1;
      }
      if (stat.mtimeMs > cutoffMs) {
        skipped.recent += 1;
        continue;
      }
      candidates.push({ src: full, bytes: stat.size, mtimeMs: stat.mtimeMs, month: new Date(stat.mtimeMs).toISOString().slice(0, 7) });
    }
  };
  if (root && fs.existsSync(root)) walk(root);
  candidates.sort((a, b) => a.mtimeMs - b.mtimeMs);
  const candidateBytes = candidates.reduce((sum, c) => sum + c.bytes, 0);
  return { totals, candidates, skipped: { ...skipped, candidateBytes } };
}

// ---------- tar.gz 打包（不引外部依赖） ----------
function octal(value, width) {
  const s = Math.max(0, Math.floor(value)).toString(8);
  return s.padStart(width - 1, '0') + '\0';
}

function tarHeader(name, size, mtimeSec) {
  const buf = Buffer.alloc(512, 0);
  let full = name.replace(/\\/g, '/');
  let prefix = '';
  if (Buffer.byteLength(full) > 100) {
    const idx = full.lastIndexOf('/', 155);
    if (idx > 0 && Buffer.byteLength(full.slice(0, idx)) <= 155) {
      prefix = full.slice(0, idx);
      full = full.slice(idx + 1);
    } else {
      full = full.slice(-99);
    }
  }
  buf.write(full, 0, 100, 'utf8');
  buf.write(octal(0o644, 8), 100, 'ascii');
  buf.write(octal(0, 8), 108, 'ascii');
  buf.write(octal(0, 8), 116, 'ascii');
  buf.write(octal(size, 12), 124, 'ascii');
  buf.write(octal(mtimeSec, 12), 136, 'ascii');
  buf.write('        ', 148, 'ascii');
  buf.write('0', 156, 'ascii');
  buf.write('ustar\0', 257, 'ascii');
  buf.write('00', 263, 'ascii');
  buf.write(prefix, 345, 155, 'utf8');
  let checksum = 0;
  for (const byte of buf) checksum += byte;
  buf.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
  return buf;
}

function tarBlocks(files) {
  const chunks = [];
  for (const file of files) {
    const data = fs.readFileSync(file.src);
    const rel = `${file.month}/${path.basename(path.dirname(path.dirname(file.src)))}-${path.basename(file.src)}`;
    chunks.push(tarHeader(rel, data.length, Math.floor(file.mtimeMs / 1000)));
    chunks.push(data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad) chunks.push(Buffer.alloc(pad));
  }
  chunks.push(Buffer.alloc(1024));
  return Buffer.concat(chunks);
}

/**
 * 把候选压进按月 tar.gz 并删除原文；写退休台账与事件。
 * @returns {{ retired, bundles }}
 */
export async function retireCandidates({
  candidates = [],
  stateRoot,
  events = null,
  now = Date.now(),
} = {}) {
  const retiredRoot = path.join(stateRoot, 'retired');
  fs.mkdirSync(retiredRoot, { recursive: true });
  fs.mkdirSync(path.join(stateRoot, 'state'), { recursive: true });
  const manifestFile = path.join(stateRoot, 'state', 'retired.jsonl');
  const byMonth = new Map();
  for (const c of candidates) {
    if (!byMonth.has(c.month)) byMonth.set(c.month, []);
    byMonth.get(c.month).push(c);
  }
  const bundles = [];
  const retiredRows = [];
  for (const [month, files] of byMonth) {
    const bundle = path.join(retiredRoot, `retired-${month}.tar.gz`);
    const tar = tarBlocks(files);
    const gz = zlib.gzipSync(tar, { level: 6 });
    fs.writeFileSync(bundle, gz);
    for (const file of files) {
      retiredRows.push({
        src: file.src,
        bytes: file.bytes,
        month,
        bundle,
        at: new Date(now).toISOString(),
      });
      try {
        fs.unlinkSync(file.src);
      } catch {
        /* 删不掉就留着，台账里已记，下次再删 */
      }
      if (events?.append) {
        try {
          events.append({
            type: 'compact.retired',
            subject: `归档退休 ${path.basename(file.src)}`,
            payload: { src: file.src, bytes: file.bytes, bundle },
          });
        } catch {
          /* 事件写失败不影响退休 */
        }
      }
    }
    bundles.push({ month, file: bundle, files: files.length, bytes: gz.length });
  }
  if (retiredRows.length) {
    fs.appendFileSync(manifestFile, retiredRows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  }
  return { retired: retiredRows.length, bundles };
}
