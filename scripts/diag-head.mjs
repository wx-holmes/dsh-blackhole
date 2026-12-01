import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { ColdStore } from '../src/modules/coldstore/index.js';
const store = new ColdStore({ root: 'A:\\tongwen\\self\\context\\billion-context\\coldstore' });
const rows = store.manifest();
let withPersona = 0;
const markers = ['【你是谁】', '【书同文车同轨】', '【你在哪个时空】', '【现在】'];
const counts = Object.fromEntries(markers.map((m) => [m, 0]));
for (const row of rows) {
  let t = '';
  try { t = zlib.brotliDecompressSync(fs.readFileSync(path.join(store.root, row.file))).toString('utf8'); } catch {}
  if (t.includes('【你是谁】')) withPersona += 1;
  for (const m of markers) if (t.includes(m)) counts[m] += 1;
}
console.log('slices', rows.length, 'withPersona', withPersona, counts);
const sample = rows.find((r) => r.seqFrom === 0);
const txt = zlib.brotliDecompressSync(fs.readFileSync(path.join(store.root, sample.file))).toString('utf8');
console.log('--- head 700 ---');
console.log(txt.slice(0, 700).replace(/\n/g, '⏎'));
console.log('--- marker offsets ---', markers.map((m) => `${m}@${txt.indexOf(m)}`).join(' '));
