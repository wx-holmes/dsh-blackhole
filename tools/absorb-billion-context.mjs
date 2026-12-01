#!/usr/bin/env node
// 把 billion-context 的原文库吸进黑洞的冷库：只读源库，产出可分片回取的压缩归档。
// 用法：
//   node tools/absorb-billion-context.mjs --dry-run            只算不写（默认）
//   node tools/absorb-billion-context.mjs --out <dir>          真写
//   node tools/absorb-billion-context.mjs --verify             写完后回读校验
// 选项：--db <path> --session <id 前缀> --limit <条数> --chunk <每片消息数>
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const DEFAULT_DB = path.join(process.env.USERPROFILE || os.homedir(), '.local', 'share', 'billion-context', 'sessions', 'index.db');

function parseArgs(argv) {
  const out = { dryRun: true, out: null, db: DEFAULT_DB, session: null, limit: Infinity, chunk: 400, verify: false, read: null, from: null, to: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--write') out.dryRun = false;
    else if (a === '--verify') out.verify = true;
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--db') out.db = argv[++i];
    else if (a === '--session') out.session = argv[++i];
    else if (a === '--limit') out.limit = Number(argv[++i]);
    else if (a === '--chunk') out.chunk = Math.max(1, Number(argv[++i]));
    else if (a === '--read') out.read = argv[++i];
    else if (a === '--from') out.from = Number(argv[++i]);
    else if (a === '--to') out.to = Number(argv[++i]);
    else if (a === '--all') out.all = true;
  }
  if (out.read) {
    if (!out.out) throw new Error('--read 需要 --out <冷库目录>');
    if (!Number.isFinite(out.from)) throw new Error('--read 需要 --from <seq>');
    return out;
  }
  if (!out.dryRun && !out.out) throw new Error('--write 必须给 --out <dir>');
  return out;
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const dayOf = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function renderPart(meta, rows) {
  const head = [
    '---',
    `session: ${meta.session}`,
    `seq: ${rows[0].seq}-${rows[rows.length - 1].seq}`,
    `messages: ${rows.length}`,
    `exported: ${meta.exportedAt}`,
    '---',
    '',
  ].join('\n');
  const body = rows.map((r) => `## [seq ${r.seq}] ${r.role}/${r.kind}\n\n${r.text}\n`).join('\n');
  return head + body;
}

// 从冷库回取一段：按 session 前缀 + seq 区间，跨片拼接，逐片校验 sha256。
function readSpan(args) {
  const root = args.out;
  const mfPath = path.join(root, 'manifest.jsonl');
  if (!fs.existsSync(mfPath)) throw new Error(`冷库没有 manifest：${mfPath}`);
  const all = fs.readFileSync(mfPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const to = Number.isFinite(args.to) ? args.to : args.from;
  const lo = Math.min(args.from, to), hi = Math.max(args.from, to);
  const exact = args.read;
  const matchedSessions = [...new Set(all.map((m) => m.session).filter((s) => s === exact || s.startsWith(exact)))];
  if (!matchedSessions.length) throw new Error(`冷库里没有这个会话：${args.read}`);
  if (!matchedSessions.includes(exact) && matchedSessions.length > 1 && !args.all) {
    throw new Error(`前缀命中了 ${matchedSessions.length} 个会话，给完整 id 或加 --all：\n  ${matchedSessions.join('\n  ')}`);
  }
  const keep = new Set(args.all ? matchedSessions : [matchedSessions.includes(exact) ? exact : matchedSessions[0]]);
  const hits = all.filter((m) => keep.has(m.session) && m.seqTo >= lo && m.seqFrom <= hi);
  if (!hits.length) throw new Error(`冷库里没有命中的分片：session=${args.read} seq=${lo}-${hi}`);

  let found = 0;
  for (const m of hits) {
    const packed = fs.readFileSync(path.join(root, m.file));
    const raw = zlib.brotliDecompressSync(packed);
    if (sha256(raw) !== m.sha256) throw new Error(`分片校验失败：${m.file}`);
    for (const block of raw.toString('utf8').split(/^## \[seq /m).slice(1)) {
      const seq = Number(block.slice(0, block.indexOf(']')));
      if (seq < lo || seq > hi) continue;
      process.stdout.write(`## [seq ${block}`);
      if (!block.endsWith('\n')) process.stdout.write('\n');
      found++;
    }
  }
  console.error(`\n[read] session=${args.read} seq=${lo}-${hi} 命中 ${found} 条，扫过 ${hits.length} 片`);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.read) return readSpan(args);
  if (!fs.existsSync(args.db)) throw new Error(`源库不存在：${args.db}`);
  const db = new DatabaseSync(args.db, { readOnly: true });

  const sessions = db.prepare(`
    select m.session_id id, count(*) n, sum(c.byte_len) bytes
    from messages m join content c on c.hash = m.content_hash
    group by m.session_id order by bytes desc
  `).all().filter((s) => !args.session || s.id.startsWith(args.session));

  const manifest = [];
  let totalRaw = 0, totalStored = 0, totalMsgs = 0, parts = 0, read = 0;
  const exportedAt = new Date().toISOString();

  for (const sess of sessions) {
    const rows = db.prepare(`
      select m.seq, m.msg_id, m.role, m.kind, c.bytes
      from messages m join content c on c.hash = m.content_hash
      where m.session_id = ? order by m.seq
    `).all(sess.id);

    for (let i = 0; i < rows.length; i += args.chunk) {
      if (read >= args.limit) break;
      const slice = rows.slice(i, i + args.chunk).map((r) => {
        let text = '';
        try { text = String(JSON.parse(Buffer.from(r.bytes).toString('utf8')).text ?? ''); }
        catch { text = Buffer.from(r.bytes).toString('utf8'); }
        return { seq: r.seq, role: r.role, kind: r.kind, text };
      });
      const md = renderPart({ session: sess.id, exportedAt }, slice);
      const raw = Buffer.from(md, 'utf8');
      const packed = zlib.brotliCompressSync(raw, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9, [zlib.constants.BROTLI_PARAM_LGWIN]: 24 },
      });
      const seqFrom = slice[0].seq, seqTo = slice[slice.length - 1].seq;
      const file = path.join(sess.id.replace(/[\\/:*?"<>|]/g, '_'), `${String(parts).padStart(4, '0')}-${seqFrom}-${seqTo}.md.br`);
      manifest.push({ session: sess.id, seqFrom, seqTo, messages: slice.length, rawBytes: raw.length, storedBytes: packed.length, file, sha256: sha256(raw) });

      if (!args.dryRun) {
        const abs = path.join(args.out, file);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, packed);
        if (args.verify) {
          const back = zlib.brotliDecompressSync(fs.readFileSync(abs));
          if (sha256(back) !== sha256(raw)) throw new Error(`回读校验失败：${abs}`);
        }
      }
      totalRaw += raw.length; totalStored += packed.length; totalMsgs += slice.length; parts++;
      read += slice.length;
    }
    if (read >= args.limit) break;
  }

  if (!args.dryRun) {
    fs.mkdirSync(args.out, { recursive: true });
    const mf = path.join(args.out, 'manifest.jsonl');
    fs.writeFileSync(mf, manifest.map((m) => JSON.stringify(m)).join('\n') + '\n', 'utf8');
  }

  const pct = totalRaw ? Math.round((100 * totalStored) / totalRaw) : 0;
  console.log(JSON.stringify({
    mode: args.dryRun ? 'dry-run' : (args.verify ? 'write+verify' : 'write'),
    db: args.db,
    out: args.out,
    sessionsTouched: new Set(manifest.map((m) => m.session)).size,
    parts, messages: totalMsgs,
    rawBytes: totalRaw, storedBytes: totalStored, storedPct: pct,
    savedBytes: totalRaw - totalStored,
    manifest: args.dryRun ? null : path.join(args.out, 'manifest.jsonl'),
  }, null, 2));
}

main();
