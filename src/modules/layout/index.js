// layout：上下文按「变化频率+重要性」分层，稳的在前、变的在后，保缓存前缀。
// 分区：50 P0 约束（永不折叠）｜420 P2 背景（折叠后才变）｜940 工作集｜9900 P1 当前要求。
// 纯函数，不读写文件；脚本与插件共用。
const CONSTRAINT_RE = /(必须|不要|禁止|不准|不许|只能|务必|一定要|统一|不能|不得)/;
const NOISE_RE = /^(http|\[|\{|<)/;

/** 稳定的 32 位 FNV-1a 指纹：只用来比较「这段有没有变」，不用于安全。 */
export function hashText(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** 归一化：去 markdown 符号、空白、统一标点，用于去重和比较。 */
export function normalizeLine(line) {
  return String(line ?? '')
    .replace(/^[\s>#*+\-0-9.、)]+/, '')
    .replace(/[`*_]/g, '')
    .replace(/^(先说清楚|先说明|注意|另外|补充|提醒|原则上)[:：]?\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 从一段文字里抽约束：含「必须/不要/禁止/只能…」的完整句子。
 * @param {string} text
 * @returns {string[]} 去重后的约束，保持出现顺序
 */
export function extractConstraints(text) {
  const out = [];
  const seen = new Set();
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = normalizeLine(raw);
    if (line.length < 6 || line.length > 200) continue;
    if (NOISE_RE.test(line)) continue;
    if (!CONSTRAINT_RE.test(line)) continue;
    // 只留断言句，不要提问句（问句里出现「必须」多半是讨论）
    if (/[?？]$/.test(line)) continue;
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(line);
  }
  return out;
}

/**
 * 只看用户消息抽约束：助手/工具输出里的「必须」不算（实测整段归档会抽 41 条噪声）。
 * @param {string[]} messages 用户消息原文
 * @param {{ max?: number }} [options]
 */
export function extractConstraintsFromUserMessages(messages, options = {}) {
  const max = Math.max(1, Number(options.max ?? 12));
  const out = [];
  const seen = new Set();
  for (const msg of messages ?? []) {
    for (const c of extractConstraints(msg)) {
      const key = c.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(c);
      if (out.length >= max) return out;
    }
  }
  return out;
}

/**
 * 从最近几条用户消息里抽「当前要求」：优先祈使句，保留原文。
 * @param {string[]} userMessages 由旧到新
 * @param {{ maxChars?: number, keep?: number }} [options]
 */
export function extractRequirement(userMessages, options = {}) {
  const keep = Math.max(1, Number(options.keep ?? 2));
  const maxChars = Math.max(80, Number(options.maxChars ?? 600));
  const recent = userMessages.slice(-keep).map((m) => String(m ?? '').trim()).filter(Boolean);
  if (!recent.length) return '';
  const picked = [];
  let anyImperative = false;
  for (const msg of recent) {
    const lines = msg.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const imperative = lines.filter((l) => /(帮我|请|把|改|加|做|写|删|跑|检查|确认|要|需要|希望)/.test(l));
    if (imperative.length) {
      picked.push(imperative.join('\n'));
      anyImperative = true;
    }
  }
  if (!anyImperative && recent.length) picked.push(recent[recent.length - 1]);
  const text = picked.join('\n---\n');
  return text.length > maxChars ? text.slice(0, maxChars) + '…' : text;
}

/**
 * 组合分区。order 与 index.js 里 blackhole-workset(940) 对齐，保持互不重叠。
 * @returns {{name:string, order:number, text:string}[]}
 */
export function composeLayout({ constraints = [], background = '', requirement = '' } = {}) {
  const sections = [];
  const list = constraints.map((c) => String(c ?? '').trim()).filter(Boolean);
  if (list.length) {
    sections.push({
      name: 'blackhole:layout-constraints',
      order: 50,
      text: `【P0 约束｜不可违反，优先于下面所有内容】\n${list.map((c) => `· ${c}`).join('\n')}`,
    });
  }
  const bg = String(background ?? '').trim();
  if (bg) {
    sections.push({
      name: 'blackhole:layout-background',
      order: 420,
      text: `【P2 背景｜历史事实，不是当前要求；要细节用 seq 查归档】\n${bg}`,
    });
  }
  const req = String(requirement ?? '').trim();
  if (req) {
    sections.push({
      name: 'blackhole:layout-requirement',
      order: 9900,
      text: `【P1 当前要求｜以此为准，按它做】\n${req}`,
    });
  }
  return sections;
}

/** 每段一个指纹 + 总指纹：输入不变时完全一致，可用来验证缓存前缀没被无意改动。 */
export function layoutSignature(sections = []) {
  return {
    total: hashText(JSON.stringify(sections.map((s) => [s.order, s.text]))),
    sections: sections.map((s) => ({ name: s.name, order: s.order, hash: hashText(s.text), chars: s.text.length })),
  };
}

export { createExperiment } from './experiment.js';
