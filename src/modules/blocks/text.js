// blocks/text：块仓库的纯文本 helper（2026-12-02 从 blocks.js 拆出）
import crypto from 'node:crypto';

export const BLOCK_ID_PREFIX = 'bhb';
export const DEFAULT_SUMMARY_CHARS = 360;
export const DEFAULT_READ_LIMIT = 20000;

export const ID_RE = /^bhb_[0-9]{8}_[0-9a-f]{8}$/;

export function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export function dayStamp(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
}

/**
 * 抽取式摘要：不调模型，按「标题行 → 小标题 → 每段首句」取，最后按字数封顶。
 * 它不如模型摘要精炼，但永远不会因为「模型不给文本 / 摘要比原文长」而失败——
 * 这正是 bili 那套的失败模式（archive.failed 的第一大原因）。
 */
export function extractiveSummary(text, maxChars = DEFAULT_SUMMARY_CHARS) {
  const source = String(text ?? '');
  if (!source.trim()) return '';
  const lines = source.split(/\r?\n/);
  const picked = [];
  let used = 0;
  const push = (line) => {
    const s = line.trim();
    if (!s) return;
    if (used >= maxChars) return;
    const room = maxChars - used;
    const piece = s.length > room ? s.slice(0, room) : s;
    picked.push(piece);
    used += piece.length + 1;
  };

  for (const line of lines) {
    if (/^#{1,6}\s/.test(line)) push(line);
    if (picked.length >= 8) break;
  }
  for (const block of source.split(/\r?\n\s*\r?\n/)) {
    const first = block.split(/\r?\n/).find((l) => l.trim());
    if (first) push(first);
    if (used >= maxChars) break;
  }
  if (!picked.length) push(source);
  return picked.join('\n').slice(0, maxChars);
}

export function splitTags(tags) {
  if (!tags) return [];
  const list = Array.isArray(tags) ? tags : String(tags).split(/[,，\s]+/);
  return list.map((t) => String(t).trim()).filter(Boolean).slice(0, 16);
}

export function tokenize(query) {
  const q = String(query ?? '').trim();
  if (!q) return [];
  const parts = q.split(/[\s,，、;；:：/|]+/).filter(Boolean);
  const out = new Set(parts);
  // 中文没有空格：整串也算一个 token，避免「一句话」被拆成一个字也命中不了
  out.add(q);
  return [...out].filter((t) => t.length > 0).slice(0, 24);
}


export function firstLine(text) {
  const line = String(text).split(/\r?\n/).find((l) => l.trim());
  return (line ?? '').trim().slice(0, 60);
}

export function snippetOf(summary, tokens) {
  const text = String(summary ?? '');
  for (const token of tokens) {
    const at = text.indexOf(token);
    if (at >= 0) {
      const start = Math.max(0, at - 24);
      return text.slice(start, start + 120).replace(/\s+/g, ' ').trim();
    }
  }
  return text.slice(0, 120).replace(/\s+/g, ' ').trim();
}

