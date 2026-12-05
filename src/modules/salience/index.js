// salience：给上下文分存在感（S0 约束/要求｜S1 决策/接口｜S2 背景｜S3 噪声）。
// 纯函数，不读写文件；用来算「噪声占多少、能减多少」，不直接改会话。
import { createHash } from 'node:crypto';

const LOG_LINE = /^\s*(?:\d{4}-\d{2}-\d{2}|\d{2}:\d{2}:\d{2}|at\s|\[?\d{2}:\d{2})/;
const DECISION = /(决策|接口|结论|方案|确定|已修|已改|决定用|路径是|函数是|导出|签名)/;
const NOISE_HINT = /(trace|日志|log|debug|批量输出|重复|已剪|已焚化|回执)/i;

const norm = (text) =>
  String(text ?? '')
    .replace(/\r/g, '')
    .replace(/\s+/g, ' ')
    .trim();

const sha = (text) => createHash('sha256').update(text).digest('hex');

/** 一段文本像不像日志堆：行多、日志行占比高、长度大。 */
export function looksLikeLog(text, lines = String(text ?? '').split('\n')) {
  if (lines.length < 40 && text.length < 6000) return false;
  const logLines = lines.filter((line) => LOG_LINE.test(line)).length;
  return logLines / Math.max(1, lines.length) >= 0.3;
}

/**
 * 分类一段事件（不看上下文时的基础判断）。
 * @param {{seq?: number, type?: string, text?: string}} block
 * @returns {{tier: 'S0'|'S1'|'S2'|'S3', reason: string}}
 */
export function classifyBlock(block) {
  const type = String(block?.type ?? '');
  const text = String(block?.text ?? '');
  const n = norm(text);
  if (!n) return { tier: 'S0', reason: '空内容，不参与' };
  if (type === 'user/message' || type === 'system/message') {
    if (/<compacted-summary>/.test(text)) return { tier: 'S2', reason: '自动压缩摘要，是背景' };
    return { tier: 'S0', reason: '用户/系统原话' };
  }
  if (type === 'tool/result') {
    if (looksLikeLog(text)) return { tier: 'S3', reason: '日志堆（行多、日志行占比高）' };
    if (text.length > 20000) return { tier: 'S3', reason: '超长输出，多半是噪音' };
    if (text.length < 400) return { tier: 'S2', reason: '短工具输出，背景' };
    return { tier: 'S2', reason: '工具输出，背景' };
  }
  if (type === 'assistant/message') {
    if (DECISION.test(n) && text.length < 1500) return { tier: 'S1', reason: '决策/接口句' };
    if (NOISE_HINT.test(n) && text.length < 600) return { tier: 'S1', reason: '结论/回执' };
    return { tier: 'S2', reason: '过程叙述，背景' };
  }
  return { tier: 'S2', reason: '其他事件，背景' };
}

/**
 * 整段事件的分类：基础分类 + 完全重复（第二次起算 S3）。
 * @param {{seq?: number, type?: string, text?: string}[]} blocks
 */
export function analyzeSalience(blocks = []) {
  const tiers = { S0: 0, S1: 0, S2: 0, S3: 0 };
  const chars = { S0: 0, S1: 0, S2: 0, S3: 0 };
  const seen = new Map();
  const noise = [];
  const decisions = [];
  for (const block of blocks) {
    const text = String(block?.text ?? '');
    const base = classifyBlock({ ...block, text });
    let tier = base.tier;
    let reason = base.reason;
    const key = sha(norm(text));
    if (tier !== 'S0' && norm(text).length >= 200) {
      const first = seen.get(key);
      if (first !== undefined) {
        tier = 'S3';
        reason = `完全重复（首次 seq ${first}）`;
      } else {
        seen.set(key, block?.seq);
      }
    }
    tiers[tier] += 1;
    chars[tier] += text.length;
    if (tier === 'S3') noise.push({ seq: block?.seq, type: block?.type, chars: text.length, reason });
    if (tier === 'S1') decisions.push({ seq: block?.seq, text: norm(text).slice(0, 120) });
  }
  const totalChars = Object.values(chars).reduce((a, b) => a + b, 0);
  return {
    blocks: blocks.length,
    tiers,
    chars,
    totalChars,
    noiseShare: totalChars ? chars.S3 / totalChars : 0,
    reclaimableChars: chars.S3,
    noise: noise.sort((a, b) => b.chars - a.chars).slice(0, 30),
    decisions: decisions.slice(0, 30),
  };
}

/**
 * 解析归档 md（## [seq] type + 正文）为事件块。
 * @param {string} markdown
 */
export function parseArchive(markdown) {
  const lines = String(markdown ?? '').split('\n');
  const blocks = [];
  let current = null;
  for (const line of lines) {
    const m = line.match(/^## \[(\d+)\]\s+(\S+)\s*$/);
    if (m) {
      if (current) blocks.push(current);
      current = { seq: Number(m[1]), type: m[2], text: '' };
      continue;
    }
    if (!current) continue;
    if (/^---\s*$/.test(line)) continue;
    if (/^# 黑洞归档/.test(line)) continue;
    current.text += line + '\n';
  }
  if (current) blocks.push(current);
  for (const block of blocks) block.text = block.text.trim();
  return blocks;
}

/**
 * 离线模拟淡化：只对 tool/result 按阈值剪中段，算省量 + 风险（中段里是否有决策/接口/路径）。
 * 不碰会话，只用来比较参数。
 */
export function simulateFade(blocks = [], { thresholdChars = 4096, headChars = 2048, tailChars = 512 } = {}) {
  const out = { blocks: 0, beforeChars: 0, fadedBlocks: 0, savedChars: 0, riskHits: 0, riskExamples: [] };
  for (const block of blocks) {
    if (String(block?.type ?? '') !== 'tool/result') continue;
    const text = String(block?.text ?? '');
    out.blocks += 1;
    out.beforeChars += text.length;
    if (text.length < thresholdChars) continue;
    const head = text.slice(0, headChars);
    const tail = tailChars > 0 ? text.slice(-tailChars) : '';
    const middle = text.slice(headChars, text.length - (tailChars > 0 ? tailChars : 0));
    if (!middle.length) continue;
    out.fadedBlocks += 1;
    out.savedChars += middle.length;
    if (/(决策|接口|结论|必须|不要|禁止|路径|A:\\)/.test(middle)) {
      out.riskHits += 1;
      if (out.riskExamples.length < 5) {
        out.riskExamples.push({ seq: block?.seq, chars: middle.length, sample: middle.replace(/\s+/g, ' ').slice(0, 80) });
      }
    }
  }
  return out;
}
