#!/usr/bin/env node
/**
 * 站台分诊 · 只读推理入口（2026-11-13 主人拍：小脑是共享能力，不是信件的接收方）
 *
 * 边界（清醒者 07:54 定的，写死在这里）：
 *   · 只从 stdin 读一封（JSON 对象）或一段 JSON 数组；不读站台、不写盘、不发消息、不生成指针
 *   · 只输出建议字段 seq/kind/wakeLevel/project/needsOwnerDecision/summary
 *   · 不输出、不决定 needsWake；叫醒仍按通道字段 needsWake，由清醒者拍
 *   · 所有判断都只是建议，误报由清醒者按阈值再定
 *
 * 用法：
 *   echo '{"seq":123,"body":"…"}' | node scripts\triage.mjs
 *   node scripts\triage.mjs < msgs.json        # 数组进，数组出
 *   选项：--model qwen3:8b  --ctx 16384  --pretty
 */
import { readFileSync, readdirSync } from 'node:fs'

const argv = process.argv.slice(2)
const flag = (name, dflt) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt
}
const MODEL = flag('model', 'qwen3:8b')
const NUM_CTX = Number(flag('ctx', '16384'))
const PRETTY = argv.includes('--pretty')

// 项目 id 只读来源：白板目录文件名；取不到就空表，不影响分诊（project 给 null）
const PROJECT_IDS = (() => {
  try {
    return readdirSync('A:\\tongwen\\handoff\\projects')
      .filter((f) => f.endsWith('.md'))
      .map((f) => f.replace(/\.md$/, ''))
  } catch {
    return []
  }
})()

const KINDS = ['notify', 'decision', '清帐', '接口变更', '测试噪音', '其他']
const LEVELS = ['L0', 'L1', 'L2']

const promptFor = (msg) => `你是信箱分诊器。读下面这封信，只输出 JSON：
{"kind":"${KINDS.join('|')}","wakeLevel":"L0|L1|L2","project":"项目 id 或 null","needsOwnerDecision":true|false,"summary":"60 字内中文摘要"}

判定口径：
- kind：催办/账单提醒=清帐；要人拍板或征求意见=decision；接口/标准/安全口径变更=接口变更；自动化测试或回执=测试噪音；普通告知=notify；都不是=其他
- wakeLevel：L0=接口/标准/安全口径变更，必须全叫；L1=只影响直接相关的人和文档 owner；L2=只落站台不叫醒（默认为它）
- project：从这些白板 id 里选一个最贴近的，认不出就 null：${PROJECT_IDS.items?.join(', ') ?? PROJECT_IDS.join(', ')}
- needsOwnerDecision：信里在等主人做选择、或明确问「要不要」才 true；只是告知一律 false
- summary：说这件事是什么、要谁做什么，不要评价

【信】
${msg}`

const normalize = (raw, seq) => {
  const asLevel = (v) => (LEVELS.includes(v) ? v : 'L2')
  const asKind = (v) => (KINDS.includes(v) ? v : '其他')
  return {
    seq: seq ?? null,
    kind: asKind(raw?.kind),
    wakeLevel: asLevel(raw?.wakeLevel),
    project: typeof raw?.project === 'string' && raw.project && raw.project !== 'null' ? raw.project : null,
    needsOwnerDecision: raw?.needsOwnerDecision === true,
    summary: typeof raw?.summary === 'string' ? raw.summary.slice(0, 120) : '',
  }
}

// 确定性兜底规则（2026-11-13）：模型对「已完成/已登记/回执」这类容易误判成接口变更或清帐，
// 用纯文本规则盖回去。规则写得窄，只盖三种高置信形态；其余仍然信模型。
const applyGuards = (out, body) => {
  const text = String(body ?? '')
  const asksOwner = /要不要|该不该|选哪个|请拍板|请定|你定|征求意见/.test(text)
  const pointer = /^【站台】/.test(text.trim()) || /读：node\s+.*station\.mjs/.test(text)
  const finished = /已(登记|完成|上线|加好|修好|通过|落站台|发回|核对)|自测通过|回执如下/.test(text) && !asksOwner
  if (pointer) {
    return { ...out, kind: '其他', wakeLevel: 'L2', project: null, needsOwnerDecision: false }
  }
  if (finished) {
    return { ...out, kind: /自测|测试|dry-run/.test(text) ? '测试噪音' : 'notify', wakeLevel: 'L2', needsOwnerDecision: false }
  }
  if (asksOwner && out.wakeLevel === 'L0' && !/标准|接口|安全口径/.test(text)) {
    return { ...out, wakeLevel: 'L1', needsOwnerDecision: true }
  }
  return out
}
const triageOne = async (item, index) => {
  const seq = item?.seq ?? null
  const body = String(item?.body ?? item?.text ?? item ?? '').slice(0, 4000)
  const prompt = promptFor(body)
  try {
    const res = await fetch('http://127.0.0.1:11434/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: MODEL,
        stream: false,
        think: false,
        format: 'json',
        messages: [{ role: 'user', content: prompt }],
        options: { num_ctx: NUM_CTX, temperature: 0.1, num_predict: 200 },
      }),
    })
    const j = await res.json()
    const text = j.message?.content ?? ''
    let parsed = null
    try { parsed = JSON.parse(text) } catch {
      const m = text.match(/\{[\s\S]*\}/)
      if (m) { try { parsed = JSON.parse(m[0]) } catch {} }
    }
    return applyGuards(normalize(parsed, seq), body)
  } catch (error) {
    // 本地模型不可用：给出「无法判断」的显式降级，不假装分诊过
    return {
      seq,
      kind: '其他',
      wakeLevel: 'L2',
      project: null,
      needsOwnerDecision: false,
      summary: '',
      error: `本地模型不可用：${error?.message ?? error}`,
    }
  }
}

const input = readFileSync(0, 'utf8').trim()
if (!input) {
  console.log(JSON.stringify({ ok: false, code: 'E_NO_INPUT', message: 'stdin 要一封 JSON 或 JSON 数组' }))
  process.exit(0)
}
let payload
try { payload = JSON.parse(input) } catch {
  payload = { body: input } // 非 JSON 就当纯文本一封信
}
const items = Array.isArray(payload) ? payload : [payload]
const results = []
for (let i = 0; i < items.length; i++) results.push(await triageOne(items[i], i))

const out = Array.isArray(payload) ? results : results[0]
console.log(PRETTY ? JSON.stringify(out, null, 2) : JSON.stringify(out))



