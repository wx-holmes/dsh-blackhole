/**
 * cards/text：从事件里抽文本与路径（纯函数，不碰 IO）。
 * 2026-12-02 从 cards-build.js 拆出：抽词和抽路径跟「怎么造卡」是两件事。
 */

const PATH_RE = /[A-Za-z]:\\[^\s"'`<>|*?，。；：、（）()\[\]{}]+/g;
const GENERIC_PATH_RE = /^([A-Za-z]:\\deepseek-harness\\|A:\\deepseek\\resources\\app\.asar|A:\\tongwen$)/i;

export function collectPaths(events) {
  const text = collectText(events);
  const set = new Set();
  for (const m of text.matchAll(PATH_RE)) {
    let p = m[0].replace(/[),.;:]+$/, '').replace(/\\\\/g, '\\');
    p = p.replace(/\\\\n.*$/, '').replace(/\\n.*$/, '');
    if (p.length < 8 || p.length > 120) continue;
    if (p.includes('&') || p.includes('\\\\')) continue;
    if (GENERIC_PATH_RE.test(p)) continue;
    set.add(p);
  }
  return [...set];
}

export function collectText(events) {
  return events.map((e) => extractText(e.data)).filter(Boolean).join('\n');
}

function checkpointBullets(text, heading, max = 4) {
  const start = text.indexOf(heading);
  if (start < 0) return [];
  const rest = text.slice(start + heading.length);
  const next = rest.search(/\n## /);
  const body = next >= 0 ? rest.slice(0, next) : rest;
  return body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('- '))
    .map((l) => l.replace(/^-\s*/, '').trim())
    .slice(0, max);
}

function isMachine(line) {
  return (
    /^[\[【](站台|SCHEDULE|自唤|知会|枢纽|清醒者|系统|闹钟|心跳|主人)/i.test(line) ||
    /^\[[^\]]{1,20}\s\d{1,2}:\d{2}\]/.test(line) ||
    /id:wm_/.test(line) ||
    /^\d+\s*条未读/.test(line) ||
    /条未读\s*·/.test(line) ||
    /^清醒者\s*↔/.test(line) ||
    /^【站台/.test(line)
  );
}

function linesOf(body) {
  const out = [];
  for (const raw of String(body).split(/\r?\n/)) {
    const line = raw
      .replace(/^#+\s*/, '')
      .replace(/^[-*>]\s*/, '')
      .replace(/\*\*/g, '')
      .trim();
    if (!line || line.length < 4) continue;
    if (line.startsWith('<') || line.startsWith('```') || line.startsWith('|')) continue;
    if (/^(Primary Request|Key Technical|Files and Code|Standing rules|Verbatim key)/i.test(line)) continue;
    if (/^\[(reasoning|result|call)\]/i.test(line)) continue;
    out.push(line);
  }
  return out;
}

function toolNames(data) {
  const blocks = data?.message?.content;
  if (!Array.isArray(blocks)) return [];
  return blocks.filter((b) => b?.type === 'tool-call').map((b) => String(b.name ?? 'tool'));
}

function shorten(text, max) {
  const flat = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!flat) return '';
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function extractText(data) {
  const message = data?.message ?? data;
  if (!message || typeof message !== 'object') return '';
  if (typeof message === 'string') return message;
  const blocks = message.content;
  if (!Array.isArray(blocks)) return typeof data?.text === 'string' ? data.text : '';
  return blocks
    .map((b) => {
      if (!b || typeof b !== 'object') return '';
      if (b.type === 'text') return String(b.text ?? '');
      if (b.type === 'tool-call') return `[call ${b.name ?? ''}]`;
      if (b.type === 'tool-result') return `[result] ${typeof b.content === 'string' ? b.content : ''}`;
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

export { checkpointBullets, isMachine, linesOf, toolNames, shorten, extractText };
