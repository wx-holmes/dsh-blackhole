#!/usr/bin/env node
/**
 * as-of 过期提醒（2026-11-11 04:2x，与护城河定的口径，第一版）。
 *
 * 立场（写死在这里，别以后手滑改成判错）：
 *   · 它**只提示，不判错**。机器不知道数字对不对，只知道「这条有多旧」。
 *   · 目的是让下一个人不是默默读到旧数，而是被提示一句。
 *
 * 规则（第一版故意最简单，别提前分类）：
 *   1. 行里有 `as-of=YYYY-MM-DD` → 超 `--days`（默认 7）天就提示。
 *   2. 行里没有 as-of，但含「会变数字」的特征（份/行/条/次/ms/pid/端口/大小/MB/条 FAILED…）→ 提示「缺 as-of」。
 *   3. 只读，不改任何板。
 *
 * 用法：
 *   node scripts/check-asof.mjs                        # 只看黑洞两块板
 *   node scripts/check-asof.mjs --all                  # 扫全部项目白板（只读）
 *   node scripts/check-asof.mjs --days 3 --file <path>
 */
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const flag = (name, dflt = '') => {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === `--${name}`) return argv[i + 1] ?? dflt;
    if (argv[i].startsWith(`--${name}=`)) return argv[i].slice(name.length + 3);
  }
  return dflt;
};

const DIR = 'A:\\tongwen\\handoff\\projects';
const days = Number(flag('days', '7')) || 7;
const now = new Date();
const TODAY = new Date(now.getTime() + 8 * 3600e3); // 北京时间按 UTC+8 粗算，只用于天数差

const MINE = ['blackhole-plugin.md', 'view-horizon.md'];
const all = argv.includes('--all');
const only = flag('file', '');
const files = only
  ? [only]
  : (all ? fs.readdirSync(DIR).filter((f) => f.endsWith('.md')).map((f) => path.join(DIR, f))
         : MINE.map((f) => path.join(DIR, f)));

// 「会变数字」的特征：读文件/跑命令能得到的东西
const VAR = /(\d+\s*份|\d+\s*行|\d+\s*条|\d+\s*次|\b\d+\s*ms\b|\bpid\b|\d+\s*MB|端口\s*\d+|\b\d{2,}ms\b|\d+\s*个片|folded|token)/i;
const ASOF = /as-of=(\d{4}-\d{2}-\d{2})/;

const dayDiff = (iso) => {
  const d = new Date(`${iso}T00:00:00+08:00`);
  return Math.floor((TODAY - d) / 86400000);
};

let stale = 0;
let missing = 0;
const lines = [];
for (const file of files) {
  if (!fs.existsSync(file)) continue;
  const rows = fs.readFileSync(file, 'utf8').split('\n');
  rows.forEach((text, idx) => {
    const m = text.match(ASOF);
    const isVar = VAR.test(text);
    if (m) {
      const age = dayDiff(m[1]);
      if (age > days) {
        stale += 1;
        lines.push(`  [过期 ${age}d] ${path.basename(file)}:${idx + 1}  ${text.trim().slice(0, 90)}`);
      }
    } else if (isVar && text.trim().startsWith('-')) {
      missing += 1;
      lines.push(`  [缺 as-of] ${path.basename(file)}:${idx + 1}  ${text.trim().slice(0, 90)}`);
    }
  });
}

console.log(`as-of 检查（只提示不判错）：文件 ${files.length} 个，阈值 ${days} 天`);
console.log(`过期 ${stale} 条 / 缺 as-of ${missing} 条`);

// 存量基线（2026-11-11 04:2x，护城河提的「这个数会长期挂着」）：
// 不补历史，但要让「新增多少条不守规矩的」一眼可见——存量不变就是守住了，涨了才要管。
const BASELINE = 'A:\\tongwen\\scratch\\asof-baseline.json';
try {
  if (fs.existsSync(BASELINE)) {
    const base = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
    const del = missing - (base.missing ?? 0);
    console.log(`存量基线 ${base.missing ?? '?'}（记录于 ${base.at ?? '?'}）→ 本次 ${missing}，${del === 0 ? '持平：没新增不守规矩的条目' : del > 0 ? `新增 ${del} 条，要管` : `少了 ${-del} 条`}`);
  } else if (fs.existsSync(fs.statSync(DIR).isDirectory() ? DIR : DIR)) {
    fs.mkdirSync(path.dirname(BASELINE), { recursive: true });
    fs.writeFileSync(BASELINE, JSON.stringify({ at: new Date().toISOString(), missing, days }, null, 2));
    console.log(`已记下存量基线 ${missing}（${BASELINE}），以后每次跑会对比新增`);
  }
} catch (error) {
  console.log(`（基线读写失败，不影响检查：${String(error?.message ?? error)}）`);
}
for (const l of lines.slice(0, 40)) console.log(l);
if (lines.length > 40) console.log(`  …还有 ${lines.length - 40} 条`);
