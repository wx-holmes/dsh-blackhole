#!/usr/bin/env node
/**
 * 复用审计（2026-12-02 从 scratch 转正）：给任意插件扫「重复处数 + 模块规模 + 最大的程序」。
 *
 * 用法：
 *   node scripts\reuse-audit.mjs                    # 默认扫黑洞（src/）
 *   node A:\dsh-plugins\dsh-tongwen\bin\reuse-audit.mjs A:\dsh-plugins\dsh-hub
 *
 * 口径：复用 = 同一份实现只存在一处。这里只数「看起来该被抽走」的模式，不自动改代码。
 * 输出三块：重复模式 / 模块规模（引 base 的文件数）/ 最大的程序。
 */
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.argv[2] || 'A:\\dsh-plugins\\dsh-blackhole'
const LIB = path.join(ROOT, 'src')
if (!fs.existsSync(LIB)) {
  console.error('找不到 src 目录：' + LIB)
  process.exit(2)
}

const files = []
function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name)
    if (e.isDirectory()) walk(p)
    else if (e.name.endsWith('.js')) files.push(p)
  }
}
walk(LIB)
const read = (p) => fs.readFileSync(p, 'utf8')

const PATTERNS = [
  ['JSON.parse(await ...readFile)', /JSON\.parse\(\s*await\s+(?:fsp|fs\.promises|fs)\.readFile/g, 10],
  ["padStart(2, '0')", /padStart\(\s*2\s*,\s*['"]0['"]\s*\)/g, 5],
  ['JSON.stringify(..., null, 2) 写盘', /JSON\.stringify\([^)]*null,\s*2\)/g, 10],
  // 非 JSON 写入（报告文本/二进制备份/名册 Markdown/原子写）不超标；JSON 写盘才是目标（base/write-json）。
  ['fsp.writeFile 直接写（非 JSON 豁免）', /(?:fsp|fs\.promises)\.writeFile\(/g, 0, 'exempt'],
  ['toISOString().slice 时间切片', /toISOString\(\)\.slice/g, 5],
]

const stats = {}
for (const [name, , target, exempt] of PATTERNS) stats[name] = { files: 0, hits: 0, target, exempt }
let totalLines = 0

// 模块判定：lib/modules/<mod>/*.js；没有 modules 目录就按 lib 下一层目录分
const modsDir = path.join(LIB, 'modules')
const byModule = {}
const modOf = (f) => {
  const rel = path.relative(LIB, f).split(path.sep)
  if (rel[0] === 'modules' && rel.length > 2) return rel[1]
  return rel.length > 1 ? rel[0] : '(根)'
}
const big = []
for (const f of files) {
  const text = read(f)
  const lines = text.split('\n').length
  totalLines += lines
  const mod = modOf(f)
  byModule[mod] ??= { files: 0, lines: 0, baseImports: 0 }
  byModule[mod].files++
  byModule[mod].lines += lines
  if (/from\s+['"]\.\.\/base\//.test(text)) byModule[mod].baseImports++
  for (const [name, re] of PATTERNS) {
    const n = (text.match(re) || []).length
    if (n > 0) { stats[name].files++; stats[name].hits += n }
  }
  big.push({ rel: path.relative(ROOT, f).split(path.sep).join('/'), lines })
}

console.log(`插件: ${ROOT}`)
console.log(`lib 下 ${files.length} 个 js，共 ${totalLines} 行\n`)

console.log('=== 重复模式（现在 / 目标 / 超标）===')
for (const [name, s] of Object.entries(stats)) {
  const over = s.exempt
    ? (s.hits > 0 ? '  ↪ 非 JSON 豁免（报告/备份/名册/原子写，人工判定）' : '')
    : (s.hits > s.target ? '  ⚠ 超标' : '')
  console.log(`${name.padEnd(32)} ${String(s.files).padStart(2)} 文件 / ${String(s.hits).padStart(3)} 处   目标 ≤${s.target}${over}`)
}

console.log('\n=== 模块规模（按行数）===')
for (const [m, v] of Object.entries(byModule).sort((a, b) => b[1].lines - a[1].lines)) {
  console.log(`${m.padEnd(14)} ${String(v.files).padStart(2)} 文件 ${String(v.lines).padStart(5)} 行   引 base: ${v.baseImports} 文件`)
}

console.log('\n=== 最大的 8 个程序（>250 行要拆）===')
for (const b of big.sort((a, b) => b.lines - a.lines).slice(0, 8)) {
  console.log(`${String(b.lines).padStart(4)} 行  ${b.rel}${b.lines > 250 ? '  ⚠' : ''}`)
}
