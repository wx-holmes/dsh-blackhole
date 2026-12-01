#!/usr/bin/env node
/**
 * 折叠后的缓存命中观察（2026-12-02）：主人发现「压缩一次，缓存命中掉到底，第二轮才回来」。
 *
 * 这个脚本把账本和折叠事件对齐，量：fold 后第 1/2/3 轮和常态的缓存命中与未命中 input。
 *
 * 用法：
 *   node scripts/cache-after-fold.mjs             # 全部历史
 *   node scripts/cache-after-fold.mjs --days 3    # 只看最近 3 天
 *
 * 已知结论（2026-12-02 实测）：折叠后第 1 轮命中 15.8%（未命中 236k）、第 2 轮 94%、
 * 第 3 轮起 97.8%，常态 97.5%。这是前缀缓存 + 折叠的机制冲突：折叠换掉前缀，
 * 第一次请求必须整段重写缓存。每次折叠 ≈ 多花 236k miss token ≈ ¥0.23；不算 bug。
 */
import fs from 'node:fs';

const argv = process.argv.slice(2);
const flag = (n, d) => {
  for (let i = 0; i < argv.length; i++) if (argv[i] === `--${n}`) return argv[i + 1] ?? d;
  return d;
};
const EV = flag('events', 'A:\\dsh-home\\blackhole\\events.jsonl');
const US = flag('usage', 'A:\\tongwen\\logs\\账本\\data\\usage-events.jsonl');
const DAYS = Number(flag('days', '0')) || 0;
const since = DAYS > 0 ? Date.now() - DAYS * 86400000 : 0;

if (!fs.existsSync(EV) || !fs.existsSync(US)) {
  console.error(`缺数据文件：\n  ${EV}\n  ${US}`);
  process.exit(2);
}

const foldsBySid = new Map();
for (const line of fs.readFileSync(EV, 'utf8').split('\n')) {
  if (!line.trim()) continue;
  let e;
  try {
    e = JSON.parse(line);
  } catch {
    continue;
  }
  if (e.type !== 'compact.archived') continue;
  const sid = e.payload?.session;
  const t = Date.parse(e.ts);
  if (!sid || !Number.isFinite(t)) continue;
  if (!foldsBySid.has(sid)) foldsBySid.set(sid, []);
  foldsBySid.get(sid).push(t);
}
for (const arr of foldsBySid.values()) arr.sort((a, b) => a - b);

const bySid = new Map();
for (const line of fs.readFileSync(US, 'utf8').split('\n')) {
  if (!line.trim()) continue;
  let r;
  try {
    r = JSON.parse(line);
  } catch {
    continue;
  }
  const t = Number(r.ts);
  if (!Number.isFinite(t) || !r.sid || (since && t < since)) continue;
  if (!bySid.has(r.sid)) bySid.set(r.sid, []);
  bySid.get(r.sid).push({ t, input: Number(r.input) || 0, cacheRead: Number(r.cacheRead) || 0 });
}

const buckets = {
  'fold后第1轮': { n: 0, ratio: 0, input: 0 },
  'fold后第2轮': { n: 0, ratio: 0, input: 0 },
  'fold后第3轮': { n: 0, ratio: 0, input: 0 },
  'fold后4+': { n: 0, ratio: 0, input: 0 },
  '常态（没折过）': { n: 0, ratio: 0, input: 0 },
};

for (const [sid, list] of bySid) {
  list.sort((a, b) => a.t - b.t);
  const folds = foldsBySid.get(sid) ?? [];
  for (let i = 0; i < list.length; i++) {
    const r = list[i];
    const total = r.input + r.cacheRead;
    if (!total) continue;
    let foldIdx = -1;
    for (let k = folds.length - 1; k >= 0; k--) {
      if (folds[k] <= r.t) {
        foldIdx = k;
        break;
      }
    }
    let key;
    if (foldIdx < 0) {
      key = '常态（没折过）';
    } else {
      let j = i;
      while (j >= 0 && list[j].t > folds[foldIdx]) j--;
      const after = i - j;
      key = after === 1 ? 'fold后第1轮' : after === 2 ? 'fold后第2轮' : after === 3 ? 'fold后第3轮' : 'fold后4+';
    }
    const b = buckets[key];
    b.n += 1;
    b.ratio += r.cacheRead / total;
    b.input += r.input;
  }
}

console.log(DAYS ? `最近 ${DAYS} 天：` : '全部历史：');
for (const [k, b] of Object.entries(buckets)) {
  if (!b.n) continue;
  console.log(
    `${k.padEnd(14)} 轮数 ${String(b.n).padStart(5)}  平均缓存命中 ${(b.ratio / b.n * 100).toFixed(1)}%  平均未命中 input ${Math.round(b.input / b.n)}`
  );
}
