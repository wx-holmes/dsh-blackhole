// 把 billion-context（bili）库里的「旧压缩块摘要」迁进黑洞自己的块仓。
//
// 为什么只迁摘要：bili 的原文（content 表，274 MB）本来就是从 DSH 会话文件派生的缓存，
// 真正的原文在 A:\dsh-home\sessions 里；它独有的东西是 806 条「已经压过的摘要」——
// 这些摘要决定了模型还记得什么，丢了就真丢了。原文另有一份冷备（整库拷贝到 A 盘）。
//
// 幂等：块 id 由内容哈希决定，重复跑只会 dedupe，不会重复写。
// 运行：A:\ai\node.exe A:\dsh-plugins\dsh-blackhole\scripts\import-bili-legacy.mjs [--dry]
import { DatabaseSync } from 'node:sqlite';
import { BlockStore } from '../src/modules/blocks/index.js';

const DB = 'C:/Users/33578/.local/share/billion-context/sessions/index.db';
const STATE_ROOT = 'A:\\dsh-home\\blackhole';
const BLOCKS_ROOT = 'A:\\dsh-home\\blackhole\\blocks';
const DRY = process.argv.includes('--dry');

const db = new DatabaseSync(DB, { readOnly: true });
const rows = db
  .prepare(
    `SELECT b.block_id, b.session_id, b.ord, b.start_seq, b.end_seq, b.start_ref, b.end_ref,
            b.tier, b.summary_hash, b.payload_json, s.label
       FROM blocks b LEFT JOIN sessions s ON s.session_id = b.session_id
      WHERE b.active = 1
      ORDER BY b.session_id, b.ord`
  )
  .all();

const store = new BlockStore({ stateRoot: STATE_ROOT, blocksRoot: BLOCKS_ROOT });

let added = 0;
let deduped = 0;
let skipped = 0;
let failed = 0;
const samples = [];

for (const r of rows) {
  let payload = {};
  try {
    payload = JSON.parse(r.payload_json ?? '{}');
  } catch {
    payload = {};
  }
  const summary = String(payload.summary ?? '').trim();
  if (!summary) {
    skipped += 1;
    continue;
  }
  const label = String(r.label ?? r.session_id ?? 'unknown');
  const topic = String(payload.topic ?? '').trim();
  const title = `${topic || r.block_id} · ${label.slice(0, 24)} · ${r.start_seq}-${r.end_seq}`;
  const content = [
    `# bili 旧压缩块 ${r.block_id}`,
    '',
    `- 会话：${label}`,
    `- 会话 id：${r.session_id}`,
    `- 区间：seq ${r.start_seq}–${r.end_seq}（ref ${r.start_ref}–${r.end_ref}），tier ${r.tier}`,
    topic ? `- 主题：${topic}` : null,
    `- 摘要哈希：${r.summary_hash}`,
    payload.runId ? `- run：${payload.runId}` : null,
    '',
    '## 摘要',
    '',
    summary,
  ]
    .filter((line) => line !== null)
    .join('\n');

  try {
    const res = store.put({
      content,
      title,
      summary: summary.slice(0, 360),
      source: `bili-legacy:${label}`,
      tags: ['bili-legacy', r.block_id, `seq:${r.start_seq}-${r.end_seq}`, `tier:${r.tier}`],
    });
    if (res.deduped) deduped += 1;
    else added += 1;
    if (samples.length < 3) samples.push({ id: res.id, title: res.title, bytes: res.bytes });
  } catch (error) {
    failed += 1;
    if (failed <= 5) console.log(`FAIL ${r.block_id}: ${error?.message ?? error}`);
  }
}

const status = store.status();
console.log(
  JSON.stringify(
    {
      dry: DRY,
      scanned: rows.length,
      added,
      deduped,
      skippedNoSummary: skipped,
      failed,
      store: { root: status.root, blocks: status.blocks, bytes: status.bytes, missing: status.missing },
      samples,
    },
    null,
    2
  )
);
db.close();
