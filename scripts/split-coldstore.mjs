#!/usr/bin/env node
/**
 * 把冷库重新切成更细的片（2026-11-14 闪回时空提的需求：400 条/片 → 200 条/片）。
 *
 * 只读原冷库、只写新目录，**不动现行 400 版**：
 *   node scripts\split-coldstore.mjs --size 200
 *   node scripts\split-coldstore.mjs --src <dir> --out <dir> --size 200
 *
 * 片内原文一个字符不改（含原有 front matter 之外的消息块），只是边界重排；
 * 每片 sha256 按「解压后明文」算，和 ColdStore 的校验口径一致。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import zlib from 'node:zlib'

const argv = process.argv.slice(2)
const flag = (name, dflt) => {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === `--${name}`) return argv[i + 1] ?? dflt
    if (argv[i].startsWith(`--${name}=`)) return argv[i].slice(name.length + 3)
  }
  return dflt
}
const SRC = flag('src', 'A:\\tongwen\\self\\context\\billion-context\\coldstore')
const OUT = flag('out', 'A:\\tongwen\\self\\context\\billion-context\\coldstore-200')
const SIZE = Number(flag('size', '200'))
const ONLY_SESSION = flag('only-session', '')   // 正则：只切匹配的会话（例如 ^session-）
const EXCLUDE = flag('exclude', '')           // 正则：跳过匹配的会话（例如 bili-whale-char）
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

const rowsAll = fs.readFileSync(path.join(SRC, 'manifest.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
const onlyRe = ONLY_SESSION ? new RegExp(ONLY_SESSION) : null
const excludeRe = EXCLUDE ? new RegExp(EXCLUDE) : null
const rows = rowsAll.filter((r) => (!onlyRe || onlyRe.test(r.session)) && (!excludeRe || !excludeRe.test(r.session)))
console.error('过滤后会话来源：' + new Set(rows.map((r) => r.session)).size + ' 个 / 片 ' + rows.length + ' 片（原始 ' + rowsAll.length + ' 片）')
const bySession = new Map()
for (const row of rows) {
  if (!bySession.has(row.session)) bySession.set(row.session, [])
  bySession.get(row.session).push(row)
}
for (const list of bySession.values()) list.sort((a, b) => a.seqFrom - b.seqFrom)

fs.mkdirSync(OUT, { recursive: true })
const manifest = []
let total = 0
const started = Date.now()

for (const [session, slices] of bySession) {
  // 会话 id 可能带 |sub:xxx（子会话），那是语义 id，不能直接当目录名（Windows 不许冒号）；
  // 与现行冷库的目录约定保持一致：|sub: 换成 _sub_，其余非法字符再兜底。
  const dirName = session.replace(/\|sub:/g, '_sub_').replace(/[^A-Za-z0-9._-]/g, '_')
  const dir = path.join(OUT, dirName)
  fs.mkdirSync(dir, { recursive: true })
  // 按「原文区间」切，不重排消息（2026-11-14 修）：
  // 第一版是把消息解出来再拼回去，尾部换行会多一层，导致同一段 digest 和 400 版对不上。
  // 现在只找每条消息头的字节位置，切片就是 raw[第 i 条头 .. 第 j 条头) 或到文件尾，原样搬。
  const all = []
  for (const row of slices) {
    const raw = zlib.brotliDecompressSync(fs.readFileSync(path.join(SRC, row.file))).toString('utf8')
    if (row.sha256 && sha256(Buffer.from(raw, 'utf8')) !== row.sha256) {
      throw new Error(`原片校验失败：${row.file}`)
    }
    const re = /^## \[seq (\d+)\] ([^\n/]+)\/([^\n]+)\n\n/gm
    let m
    while ((m = re.exec(raw)) !== null) {
      all.push({ seq: Number(m[1]), role: m[2], kind: m[3], headerStart: m.index, bodyStart: re.lastIndex, raw })
    }
  }
  all.sort((a, b) => a.seq - b.seq)
  let idx = 0
  for (let i = 0; i < all.length; i += SIZE) {
    const chunk = all.slice(i, i + SIZE)
    const first = chunk[0]
    const next = all[i + SIZE]
    const from = first.seq
    const to = chunk[chunk.length - 1].seq
    // 边界：同片内切到下一个消息头；跨片时到当前文件尾（换片处的原文本来就是分开的）
    const endPos = next && next.raw === first.raw ? next.headerStart : first.raw.length
    const body = first.raw.slice(first.headerStart, endPos)
    const header = `---\nsession: ${session}\nseq: ${from}-${to}\nmessages: ${chunk.length}\nexported: ${new Date().toISOString()}\n---\n`
    const text = header + body
    const buf = zlib.brotliCompressSync(Buffer.from(text, 'utf8'), {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: text.length },
    })
    const file = path.join(dirName, `${String(idx).padStart(4, '0')}-${from}-${to}.md.br`)
    fs.writeFileSync(path.join(OUT, file), buf)
    manifest.push({
      session, seqFrom: from, seqTo: to, messages: chunk.length,
      rawBytes: Buffer.byteLength(text, 'utf8'), storedBytes: buf.length,
      file, sha256: sha256(Buffer.from(text, 'utf8')),
    })
    total += 1
    idx += 1
  }
}
fs.writeFileSync(path.join(OUT, 'manifest.jsonl'), manifest.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')
const ms = Date.now() - started
console.log(JSON.stringify({
  ok: true, src: SRC, out: OUT, sliceSize: SIZE, sessions: bySession.size,
  slices: total, manifestBytes: fs.statSync(path.join(OUT, 'manifest.jsonl')).size, ms,
}, null, 2))



