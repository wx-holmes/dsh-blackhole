import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { ColdStore, tokenizeQuery } from '../src/modules/coldstore/index.js';
const store = new ColdStore({ root: 'A:\\tongwen\\self\\context\\billion-context\\coldstore' });
const rows = store.manifest();
const docs = [];
for (const row of rows) {
  try { docs.push(zlib.brotliDecompressSync(fs.readFileSync(path.join(store.root, row.file))).toString('utf8')); } catch {}
}
const total = docs.length;
const samples = fs.readFileSync('A:\\tongwen\\handoff\\研究\\召回评测-样本-v1\\samples-v1.jsonl','utf8').trim().split('\n').map(JSON.parse);
for (const s of samples.filter((x) => x.group === 'pos')) {
  const toks = tokenizeQuery(s.query);
  const parts = toks.map((t) => {
    const df = docs.filter((d) => d.includes(t)).length;
    return `${t}:${Math.round((df / total) * 100)}%`;
  });
  console.log(s.id, parts.join(' '));
}

