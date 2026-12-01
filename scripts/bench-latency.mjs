// 量接口自报延迟（倒排路径）：直接跑 CLI，收集 latencyMs 与单次 wall time
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const SAMPLE = 'A:\\tongwen\\handoff\\研究\\召回评测-样本-v1\\samples-v1.jsonl';
const EXE = 'A:\\ai\\node.exe';
const CLI = 'A:\\dsh-plugins\\dsh-blackhole\\bin\\retrieve-idx.mjs';
const topK = Number(process.argv[2] || 20);
const rows = fs.readFileSync(SAMPLE, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));

const lat = [];
const wall = [];
for (const r of rows) {
  const t0 = process.hrtime.bigint();
  const out = execFileSync(EXE, [CLI, '--query', r.query, '--topK', String(topK)], { encoding: 'utf8' });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  let j = null;
  try { j = JSON.parse(out.trim().split('\n').pop()); } catch {}
  wall.push(ms);
  lat.push(j?.latencyMs ?? null);
}
const q = (arr, p) => {
  const s = arr.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  return s.length ? Number(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))].toFixed(2)) : null;
};
console.log(`topK=${topK} samples=${rows.length}`);
console.log(`接口自报 latencyMs: p50=${q(lat, 50)} p95=${q(lat, 95)} min=${Math.min(...lat.filter((x) => x != null))} max=${Math.max(...lat.filter((x) => x != null))}`);
console.log(`客户端 wall: p50=${q(wall, 50)} p95=${q(wall, 95)} min=${Math.min(...wall).toFixed(1)} max=${Math.max(...wall).toFixed(1)}`);
