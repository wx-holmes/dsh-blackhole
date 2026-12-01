#!/usr/bin/env node
// 冷库片级目录（2026-11-13 主人拍：用本地 8b 给 182 片各写一句话主题 + 关键词）
//
// 为什么：检索现在能给「哪片」，但看不出「这片讲什么」。片级目录让命中自带解释。
// 做法：每片 brotli 解压后取头/中/尾三段（默认各 6000 字符）喂本地模型，要求严格 JSON。
// 不进线上调用、不花钱；只读片、只写目录文件，不碰索引与归档。
//
// 用法：
//   node scripts\slice-topics.mjs                 # 全量（可断点续跑）
//   node scripts\slice-topics.mjs --limit 3       # 先跑 3 片看质量
//   node scripts\slice-topics.mjs --model qwen3:8b --window 6000
import { readFile, appendFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { brotliDecompressSync } from 'node:zlib'

const STORE = 'A:\\tongwen\\self\\context\\billion-context\\coldstore'
const MANIFEST = `${STORE}\\manifest.jsonl`
const OUT = `${STORE}\\.index\\slice-topics.jsonl`
const LOG = `${STORE}\\.index\\slice-topics.log`
const args = process.argv.slice(2)
const getArg = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const MODEL = getArg('model', 'qwen3:8b')
const WINDOW = Number(getArg('window', '6000'))
const LIMIT = Number(getArg('limit', '0'))
const NUM_CTX = Number(getArg('ctx', '32768'))

const log = async (line) => {
  const msg = `[${new Date().toISOString()}] ${line}`
  console.log(msg)
  await appendFile(LOG, msg + '\n', 'utf8')
}

const done = new Set()
if (existsSync(OUT)) {
  for (const line of (await readFile(OUT, 'utf8')).split('\n')) {
    if (!line.trim()) continue
    try { done.add(JSON.parse(line).file) } catch {}
  }
}

const sample = (text) => {
  const body = text.replace(/^---[\s\S]*?---\n/, '')
  if (body.length <= WINDOW * 3) return body
  const head = body.slice(0, WINDOW)
  const midStart = Math.max(0, Math.floor(body.length / 2 - WINDOW / 2))
  const mid = body.slice(midStart, midStart + WINDOW)
  const tail = body.slice(-WINDOW)
  return `【开头】\n${head}\n\n【中间】\n${mid}\n\n【结尾】\n${tail}`
}

const ask = async (text) => {
  const prompt = `这是一段按时间顺序记录的对话（只给了开头/中间/结尾三段）。请判断它主要在干什么。
只输出 JSON，不要解释：
{"topic":"一句话主题，20~40字，说清在做什么事","keywords":["3到6个关键词"],"space":"涉及的时空或人名，判断不出就 null"}

【对话】
${text}`
  const t0 = Date.now()
  const res = await fetch('http://127.0.0.1:11434/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: MODEL, stream: false, think: false, format: 'json',
      messages: [{ role: 'user', content: prompt }],
      options: { num_ctx: NUM_CTX, temperature: 0.1, num_predict: 300 },
    }),
  })
  const j = await res.json()
  const raw = j.message?.content ?? ''
  let parsed = null
  try { parsed = JSON.parse(raw) } catch {
    const m = raw.match(/\{[\s\S]*\}/)
    if (m) { try { parsed = JSON.parse(m[0]) } catch {} }
  }
  return { parsed, raw, ms: Date.now() - t0, promptTokens: j.prompt_eval_count ?? 0 }
}

const rows = (await readFile(MANIFEST, 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l))
const todo = rows.filter((r) => !done.has(r.file))
const batch = LIMIT > 0 ? todo.slice(0, LIMIT) : todo
await log(`开始：共 ${rows.length} 片，已完成 ${done.size}，本次做 ${batch.length} 片（模型 ${MODEL}，窗口 ${WINDOW} 字符）`)

let n = 0
for (const row of batch) {
  n += 1
  const path = `${STORE}\\${row.file}`
  let text = ''
  try {
    text = brotliDecompressSync(await readFile(path)).toString('utf8')
  } catch (error) {
    await log(`解压失败 ${row.file}: ${error?.message}`)
    continue
  }
  const pick = sample(text)
  const r = await ask(pick)
  const record = {
    file: row.file,
    session: row.session,
    seqFrom: row.seqFrom,
    seqTo: row.seqTo,
    messages: row.messages,
    topic: r.parsed?.topic ?? null,
    keywords: Array.isArray(r.parsed?.keywords) ? r.parsed.keywords.slice(0, 8) : [],
    space: r.parsed?.space ?? null,
    model: MODEL,
    ms: r.ms,
    promptTokens: r.promptTokens,
    at: new Date().toISOString(),
    raw: r.parsed ? undefined : r.raw.slice(0, 200),
  }
  await appendLine(record)
  if (n % 5 === 0 || n === batch.length) {
    await log(`进度 ${n}/${batch.length}：${row.file} → ${record.topic ?? '（没解析出来）'}（${r.ms}ms / ${r.promptTokens} tok）`)
  }
}

async function appendLine(obj) {
  await appendFile(OUT, JSON.stringify(obj) + '\n', 'utf8')
}
await log(`完成：本次 ${batch.length} 片`)
