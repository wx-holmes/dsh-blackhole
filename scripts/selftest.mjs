#!/usr/bin/env node
/**
 * 黑洞自检：按《分层契约》第 2 条，一次跑完所有「能无害验的」能力。
 * 只读、不写盘、不过门。
 *
 * 用法：node scripts/selftest.mjs [--json]
 *
 * 检查项：
 *   1. load.json 存在且是新的、工具清单 6 个
 *   2. 心跳 < 5 分钟
 *   3. 检索口 /health 通
 *   4. 检索口 /cards/search 能返回 ok
 *   5. organ.json 能解析、cards.search 是 http 只读
 */
import fs from 'node:fs';
import http from 'node:http';

const argv = process.argv.slice(2);
const JSON_OUT = argv.includes('--json');
const STATE = 'A:\\dsh-home\\blackhole';
const results = [];

function check(name, fn) {
  try {
    const detail = fn();
    results.push({ ok: true, name, detail: detail ?? '' });
  } catch (error) {
    results.push({ ok: false, name, detail: String(error?.message ?? error) });
  }
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('timeout')));
  });
}

check('load.json 新鲜 + 工具 6 个', () => {
  const load = JSON.parse(fs.readFileSync(`${STATE}\\load.json`, 'utf8'));
  const ageMin = (Date.now() - Date.parse(load.at)) / 60000;
  if (ageMin > 60) throw new Error(`load.json 已 ${Math.round(ageMin)} 分钟没更新`);
  if ((load.tools ?? []).length !== 6) throw new Error(`工具数 ${load.tools?.length ?? 0}，应为 6`);
  return `at=${load.at} tools=${load.tools.length} searchHttp=${load.searchHttp ?? '空'}`;
});

check('压缩引擎已构造（load.engine.ok + trace 有 constructor）', () => {
  const load = JSON.parse(fs.readFileSync(`${STATE}\\load.json`, 'utf8'));
  const engine = load.engine ?? {};
  if (engine.ok !== true) throw new Error(`engine.ok=${engine.ok ?? '缺失'} ${engine.error ?? ''}`.trim());
  // 二次确认：apply 之后 trace 里应有 constructor 行（防 load.engine 被旧值补写骗过）
  const traceFile = load.trace ?? 'A:\\dsh-plugins\\dsh-blackhole\\trace.log';
  if (fs.existsSync(traceFile)) {
    const since = Date.parse(load.at) - 5000;
    const lines = fs.readFileSync(traceFile, 'utf8').split('\n').slice(-400);
    const hit = lines.some((line) => {
      const m = /^(\d{4}-\d\d-\d\dT[\d:.]+Z) constructor: auto=/.exec(line);
      return m && Date.parse(m[1]) >= since;
    });
    if (!hit) throw new Error('trace 里没有 apply 之后的 constructor: auto= 行');
  }
  return `engine.ok=${engine.ok} checkedAt=${engine.checkedAt ?? '?'}`;
});

check('心跳 < 5 分钟', () => {
  const hb = JSON.parse(fs.readFileSync(`${STATE}\\state\\heartbeat.json`, 'utf8'));
  const ageMin = (Date.now() - hb.tsMs) / 60000;
  if (ageMin > 5) throw new Error(`心跳 ${Math.round(ageMin)} 分钟前`);
  return `pid=${hb.pid} age=${Math.round(ageMin * 60)}s`;
});

check('organ.json 可解析 + cards.search 是 http 只读', () => {
  const organ = JSON.parse(fs.readFileSync('A:\\dsh-plugins\\dsh-blackhole\\organ.json', 'utf8'));
  const ability = (organ.abilities ?? []).find((a) => a.name === 'blackhole.cards.search');
  if (!ability) throw new Error('没有 blackhole.cards.search');
  if (ability.entry?.type !== 'http') throw new Error(`entry.type=${ability.entry?.type}`);
  if (ability.sideEffect !== 'read') throw new Error(`sideEffect=${ability.sideEffect}`);
  return `abilities=${organ.abilities.length}`;
});

const base = (() => {
  try {
    return JSON.parse(fs.readFileSync(`${STATE}\\load.json`, 'utf8')).searchHttp || 'http://127.0.0.1:18788';
  } catch {
    return 'http://127.0.0.1:18788';
  }
})();

try {
  const health = await getJson(`${base}/health`);
  results.push({ ok: health.ok === true, name: '检索口 /health', detail: JSON.stringify(health) });
} catch (error) {
  results.push({ ok: false, name: '检索口 /health', detail: String(error?.message ?? error) });
}

try {
  const res = await getJson(`${base}/cards/search?query=${encodeURIComponent('折叠')}&limit=1`);
  results.push({
    ok: res.ok === true && res.count >= 0,
    name: '检索口 /cards/search',
    detail: `count=${res.count} scanned=${res.scanned}`,
  });
} catch (error) {
  results.push({ ok: false, name: '检索口 /cards/search', detail: String(error?.message ?? error) });
}

if (JSON_OUT) {
  console.log(JSON.stringify({ ok: results.every((r) => r.ok), results }, null, 2));
} else {
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  ${r.detail}`);
  const pass = results.filter((r) => r.ok).length;
  console.log(`\nselftest: ${pass}/${results.length} pass`);
}
process.exitCode = results.every((r) => r.ok) ? 0 : 1;
