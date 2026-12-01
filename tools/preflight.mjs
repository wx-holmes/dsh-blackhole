#!/usr/bin/env node
/**
 * 出厂自检（每次重启后、每次改完插件跑一遍）。
 *
 * 由来：2026-11-05 到 11-07 之间，黑洞一共被线上抓到五次错——unknown key、
 * 工具缺 output、注册落空、账本读不到 ts、采样漏字段。五次都是同一个病：
 * 「改完之后没有任何东西告诉我它到底活没活」。这份自检就是补那个东西。
 *
 * 它只读、不改：读 trace / 采样 / 事件 / 冷库，按「上线时该成立的事实」逐条判。
 * 退出码非 0 = 有红灯，别急着宣布完成。
 *
 * 用法：node tools/preflight.mjs [--quiet]
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const HOME = process.env.USERPROFILE || os.homedir();
const args = process.argv.slice(2);
const quiet = args.includes('--quiet');

const PLUGIN = process.env.BLACKHOLE_PLUGIN_ROOT || 'A:\\dsh-plugins\\dsh-blackhole';
const STATE = process.env.BLACKHOLE_STATE_ROOT || 'A:\\dsh-home\\blackhole';
const SAMPLE = process.env.BLACKHOLE_SAMPLE || 'A:\\tongwen\\logs\\视界实验\\surface.jsonl';
const TRACE = process.env.BLACKHOLE_TRACE || path.join(PLUGIN, 'trace.log');
const EVENTS = path.join(STATE, 'events.jsonl');
const COLD = process.env.BLACKHOLE_COLD_STORE || 'A:\\tongwen\\self\\context\\billion-context\\coldstore';

const EXPECTED_TOOLS = ['bh_compress', 'bh_restore', 'bh_search', 'bh_restore_span', 'bh_status'];
const checks = [];
const check = (name, fn) => {
  try {
    checks.push({ name, ...fn() });
  } catch (error) {
    checks.push({ name, ok: false, detail: String(error?.message ?? error) });
  }
};

/**
 * 读整份日志（上限 32MB，超过只读尾部）。
 *
 * 2026-11-07 22:43 修：原来只读最后 2000 行，结果启动行被后面两小时的活动挤出窗口，
 * 三次「找不到 apply OK / 没有注册行 / 没有 dailyHorizon」全是假红灯——插件活得好好的。
 * 判「加载过没有」必须看整份文件里最后一次，不能看尾部窗口。
 */
const tail = (file, maxBytes = 32 * 1024 * 1024) => {
  if (!fs.existsSync(file)) throw new Error(`文件不存在：${file}`);
  const size = fs.statSync(file).size;
  if (size <= maxBytes) return fs.readFileSync(file, 'utf8').trimEnd().split('\n');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(maxBytes);
    fs.readSync(fd, buf, 0, maxBytes, size - maxBytes);
    return buf.toString('utf8').replace(/^[^\n]*\n/, '').trimEnd().split('\n');
  } finally {
    fs.closeSync(fd);
  }
};
const readJsonl = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => {
  try { return JSON.parse(line); } catch { return null; }
}).filter(Boolean);
const ms = (row) => (typeof row.ts === 'number' ? row.ts : (Number.isFinite(row.tsMs) ? row.tsMs : Date.parse(row.ts)));
const ageMin = (t) => (Date.now() - t) / 60000;
const fmtAge = (t) => `${ageMin(t).toFixed(1)} 分钟前`;

// 1. 插件真的加载了，而且没抛
//    2026-11-10 21:30：优先读 state/load.json（apply 完写的那份标记），日志只做兜底。
//    今天 02:57 trace.log 换新文件后，下面三条全变假红灯（插件明明活着：心跳、采样、折叠都在动）。
const LOAD = path.join(STATE, 'load.json');
const readLoad = () => {
  if (!fs.existsSync(LOAD)) return null;
  try {
    return JSON.parse(fs.readFileSync(LOAD, 'utf8'));
  } catch {
    return null;
  }
};
const load = readLoad();
const loadAgeMin = load?.at ? ageMin(Date.parse(load.at)) : null;
const traceAll = () => [...(fs.existsSync(`${TRACE}.old`) ? tail(`${TRACE}.old`) : []), ...tail(TRACE)];

check('插件加载（state/load.json 标记；无标记时退回 trace）', () => {
  if (load) {
    const fresh = loadAgeMin != null && loadAgeMin < 60 * 24 * 30;
    return {
      ok: fresh,
      detail: fresh
        ? `load.json ${load.at} v${load.version}（${loadAgeMin.toFixed(0)} 分钟前）`
        : `load.json 太旧：${load.at}`,
    };
  }
  const lines = traceAll();
  let okIndex = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].includes('apply: ctx.plugin(Engine) OK')) { okIndex = i; break; }
  }
  if (okIndex < 0) return { ok: false, detail: '没有 load.json，trace 里也找不到 apply OK' };
  const errs = lines.slice(okIndex).filter((l) => /THREW|FAILED|Error:/.test(l));
  return { ok: errs.length === 0, detail: errs.length ? errs.slice(-2).join(' | ') : lines[okIndex].slice(0, 60) };
});

// 2. 工具一个不少（注册行是实时的唯一证据：工具表本身读不到）
check(`工具注册齐全（${EXPECTED_TOOLS.join(', ')}）`, () => {
  if (Array.isArray(load?.tools)) {
    const missing = EXPECTED_TOOLS.filter((n) => !load.tools.includes(n));
    return {
      ok: missing.length === 0,
      detail: missing.length ? `缺 ${missing.join(', ')}（实际 ${load.tools.join(',') || 'none'}）` : `${load.tools.length} 个（load.json）`,
    };
  }
  const lines = traceAll().filter((l) => l.includes('block tools registered'));
  if (!lines.length) return { ok: false, detail: 'trace 里没有注册行' };
  const last = lines[lines.length - 1];
  const got = (last.split('registered:')[1] ?? '').split(',').map((s) => s.trim()).filter((s) => s && s !== '(none)');
  const missing = EXPECTED_TOOLS.filter((n) => !got.includes(n));
  return { ok: missing.length === 0, detail: missing.length ? `缺 ${missing.join(', ')}（实际 ${got.join(',') || 'none'}）` : `${got.length} 个` };
});

// 3. 日轮换能被解析（今天不生效也算通过，但要说清）
check('日轮换配置可解析', () => {
  if (load) {
    if (load.dailyHorizon) {
      const d = load.dailyHorizon;
      return { ok: true, detail: `${d.day} → ${d.ratio}（第 ${(d.dayIndex ?? 0) + 1}/${d.total ?? '?'} 档，start ${d.start}${d.clamped ? '，已夹线' : ''}）` };
    }
    return { ok: false, detail: 'load.json 里 dailyHorizon 为空（配置没读到或被剥掉）' };
  }
  const lines = traceAll().filter((l) => l.includes('dailyHorizon'));
  if (!lines.length) return { ok: false, detail: 'trace 里没有 dailyHorizon 行（配置没读到或被剥掉）' };
  return { ok: true, detail: lines[lines.length - 1].split('apply: ')[1]?.slice(0, 80) ?? '' };
});

// 4. 采样：只验「内容对不对」，不验「活不活跃」
//    2026-11-08 01:37 修：原来把「15 分钟没新样本」当红灯，可没人在对话时引擎根本不跑，
//    护城河在空闲时段连报三次假红灯。活不活着看心跳（第 7 项），采样陈旧只写进 detail。
check('采样字段齐全（陈旧只提示，不判死）', () => {
  const rows = readJsonl(SAMPLE).slice(-5);
  if (!rows.length) return { ok: false, detail: '采样文件为空' };
  const last = rows[rows.length - 1];
  const t = ms(last);
  const missing = ['folded', 'threshold', 'foldSegments'].filter((k) => last[k] === undefined);
  const age = ageMin(t);
  return {
    ok: missing.length === 0,
    detail: `最后一条 ${fmtAge(t)}${missing.length ? `，缺字段 ${missing.join(',')}` : ''}${age > 15 ? '（空闲期，判定看心跳）' : ''}`,
  };
});

// 5. 事件：只验字段（账本靠 tsMs），新鲜度同样不判死
check('事件字段齐全（带 tsMs）', () => {
  const rows = readJsonl(EVENTS).slice(-200);
  if (!rows.length) return { ok: false, detail: 'events.jsonl 为空' };
  const withMs = rows.filter((r) => Number.isFinite(r.tsMs)).length;
  const last = rows[rows.length - 1];
  return {
    ok: withMs === rows.length,
    detail: `最近 200 条里 ${withMs} 条带 tsMs；最后一条 ${fmtAge(ms(last))}`,
  };
});

// 6. 归档区间有效（两个整数、不相等、跨度 ≥ 1）
//    2026-11-08 01:37 修：原来断言「from 必须大于 to」，其实方向只是父类遍历方向的副作用。
//    23:43 那条 9→60 是正序、照样归档成功——按方向判死是假红灯。只看区间本身有效。
check('归档区间有效（整数、不相等）', () => {
  const rows = readJsonl(EVENTS).filter((r) => r.type === 'compact.archived').slice(-30);
  if (!rows.length) return { ok: true, detail: '最近没有归档事件，跳过' };
  const invalid = rows.filter((r) => {
    const p = r.payload ?? {};
    return !Number.isFinite(p.start) || !Number.isFinite(p.end) || p.start === p.end;
  });
  const forward = rows.filter((r) => r.payload?.end > r.payload?.start).length;
  return {
    ok: invalid.length === 0,
    detail: invalid.length
      ? `${invalid.length}/30 条区间无效（缺数或首尾相等）`
      : `${rows.length} 条区间有效（正序 ${forward} / 反序 ${rows.length - forward}，方向不作判据）`,
  };
});

// 7. 心插头：心跳必须是「无条件重写」的那个文件（契约 §四），不能拿 trace.log 顶
check('心插头心跳新鲜（state/heartbeat.json）', () => {
  const hb = process.env.BLACKHOLE_HEARTBEAT || path.join(STATE, 'state', 'heartbeat.json');
  if (!fs.existsSync(hb)) {
    return { ok: false, detail: `没有心跳文件 ${hb}（心跳代码要重启一次才生效）` };
  }
  const beat = JSON.parse(fs.readFileSync(hb, 'utf8'));
  const age = ageMin(beat.tsMs ?? Date.parse(beat.ts));
  return { ok: age < 5, detail: `${fmtAge(beat.tsMs ?? Date.parse(beat.ts))}，pid ${beat.pid}` };
});

// 8. 冷库可读，片数对得上
check('冷库 manifest 与文件一致', () => {
  const mf = path.join(COLD, 'manifest.jsonl');
  if (!fs.existsSync(mf)) return { ok: false, detail: `冷库没有 manifest：${mf}` };
  const rows = readJsonl(mf);
  const missing = rows.filter((r) => !fs.existsSync(path.join(COLD, r.file)));
  return { ok: missing.length === 0, detail: `${rows.length} 片${missing.length ? `，缺 ${missing.length} 个文件` : '，文件齐全'}` };
});

// 输出
const red = checks.filter((c) => !c.ok);
if (!quiet) {
  for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.detail ? `  — ${c.detail}` : ''}`);
}
console.log(`preflight: ${checks.length - red.length}/${checks.length} pass${red.length ? `（${red.map((c) => c.name).join('；')}）` : ''}`);
process.exit(red.length === 0 ? 0 : 1);

