import { sha256 } from '../base/index.js';
import {
  checkpointBullets,
  collectPaths,
  collectText,
  extractText,
  isMachine,
  linesOf,
  shorten,
  toolNames,
} from './text.js';

/**
 * 索引卡（2026-11-30 v2；2026-12-02 拆出 text.js）：原文的检索入口，不承担回答职责。
 * 端口不变：事件数组进，卡片对象出；不碰 IO。
 */

const CHECKPOINT_RE = /automatically generated checkpoint|<compacted-summary>/i;
const RUNTIME_RE =
  /【你是谁】|【现在】|【共享记忆|【常驻卡|Current working directory:|Current DSH file policy[:：]|DSH file sandbox|Current runtime context|Browser time|scheduled message from the user/i;
const MACHINE_RE =
  /^\[(站台|SCHEDULE|自唤|知会|枢纽|清醒者|系统|闹钟|心跳)/i || /^\[[^\]]{1,14}\s\d{1,2}:\d{2}\]/;
const NOISE_LINE_RE =
  /^(You are the root agent|The following information describes your current session|This is an automatically generated|你的名字是|这段只决定语气)/i;
const CUE_RE = /因为|所以|原因是|要避免|否则|宁可|而不是|不选|权衡|代价是|决定|改成|不再/;

export function buildCard({ sid, date, events, archivePath, now = () => new Date() }) {
  if (!events.length) throw new Error('buildCard: events 不能为空');
  const first = events[0];
  const last = events[events.length - 1];
  const text = collectText(events);
  const cardId = `bh_${date.replace(/-/g, '')}_${sha256(`${sid}|${first.seq}|${last.seq}|${text.slice(0, 64)}`).slice(0, 8)}`;
  const content = realContent(events);
  const title = deriveTitle(events);
  const summary = deriveSummary(events);
  return {
    cardId,
    sid,
    title,
    date,
    range: [first.seq, last.seq],
    events: events.length,
    summary,
    rationale: deriveRationale(events),
    pointer: { session: sid, seqFrom: first.seq, seqTo: last.seq, how: 'bh_restore_span' },
    src: archivePath,
    tags: deriveTags(events),
    structure: collectPaths(events).slice(0, 6),
    tier: content ? 'hot' : 'noise',
    heat: 0,
    supersededBy: null,
    createdAt: now().toISOString(),
  };
}

/** 有实质内容吗：非 checkpoint/runtime 的用户话或助手话至少一条。 */
function realContent(events) {
  return events.some((e) => {
    if (e.type !== 'user/message' && e.type !== 'assistant/message') return false;
    const t = extractText(e.data);
    if (!t || t.trim().length < 24) return false;
    return !CHECKPOINT_RE.test(t) && !RUNTIME_RE.test(t.slice(0, 2500));
  });
}

/** 第一条「像人说的」用户话（跳过 checkpoint、运行时注入、站台通知）。 */
function firstRealUserLine(events) {
  for (const event of events) {
    if (event.type !== 'user/message') continue;
    const raw = extractText(event.data);
    if (!raw || CHECKPOINT_RE.test(raw) || RUNTIME_RE.test(raw.slice(0, 2000))) continue;
    for (const line of linesOf(raw)) {
      if (line.length < 6) continue;
      if (NOISE_LINE_RE.test(line) || isMachine(line)) continue;
      return line;
    }
  }
  return '';
}

/** 标题：真实用户话 > checkpoint 请求原话 > 助手话 > 区间描述。 */
export function deriveTitle(events, first = events[0], last = events[events.length - 1]) {
  const users = events.filter((e) => e.type === 'user/message');
  for (const event of users) {
    const raw = extractText(event.data);
    if (!raw || CHECKPOINT_RE.test(raw) || RUNTIME_RE.test(raw.slice(0, 2500))) continue;
    for (const line of linesOf(raw)) {
      if (line.length < 6 || line.length > 80) continue;
      if (NOISE_LINE_RE.test(line) || isMachine(line)) continue;
      return shorten(line, 44);
    }
  }
  const checkpoint = users.find((e) => CHECKPOINT_RE.test(extractText(e.data)));
  if (checkpoint) {
    const bullets = checkpointBullets(extractText(checkpoint.data), '## Primary Request and Intent', 2).filter(
      (b) => b.length > 8 && !b.endsWith(':') && !/^Verbatim/i.test(b)
    );
    if (bullets.length) {
      const quoted = bullets.join(' ').match(/「([^」]{6,60})」/);
      return shorten(quoted ? quoted[1] : bullets[0], 44);
    }
  }
  for (const event of events) {
    if (event.type !== 'assistant/message') continue;
    const raw = extractText(event.data);
    if (!raw || RUNTIME_RE.test(raw.slice(0, 2500))) continue;
    const line = linesOf(raw)[0];
    if (line && !NOISE_LINE_RE.test(line) && !isMachine(line)) return shorten(line, 44);
  }
  return `${first.type} 区间 ${first.seq}-${last.seq}`;
}

/** 规则摘要（不调模型）：起点/承接/收尾/工具/结构/为什么。 */
export function deriveSummary(events) {
  const parts = [];
  const user = events.find(
    (e) => e.type === 'user/message' && !CHECKPOINT_RE.test(extractText(e.data)) && !RUNTIME_RE.test(extractText(e.data).slice(0, 2000))
  );
  const checkpoint = events.find((e) => e.type === 'user/message' && CHECKPOINT_RE.test(extractText(e.data)));
  const assists = events.filter((e) => e.type === 'assistant/message' && !RUNTIME_RE.test(extractText(e.data).slice(0, 2000)));
  const lastAssistant = [...assists].reverse()[0];

  if (checkpoint) {
    const carried = checkpointBullets(extractText(checkpoint.data), '## Primary Request and Intent', 2)
      .filter((b) => b.length > 8 && !b.endsWith(':') && !/^Verbatim/i.test(b))
      .map((b) => shorten(b, 80));
    if (carried.length) parts.push(`承接：${carried.join('｜')}`);
  }
  const startLine = firstRealUserLine(events);
  if (startLine) parts.push(`起点：${shorten(startLine, 70)}`);
  if (lastAssistant) {
    const tails = linesOf(extractText(lastAssistant.data)).filter((l) => !isMachine(l) && !NOISE_LINE_RE.test(l));
    if (tails.length) parts.push(`收尾：${shorten(tails[tails.length - 1], 60)}`);
  }
  const tools = events.filter((e) => e.type === 'assistant/message').flatMap((e) => toolNames(e.data));
  if (tools.length) parts.push(`工具：${[...new Set(tools)].join(', ')}`);
  const paths = collectPaths(events);
  if (paths.length) parts.push(`结构：${paths.slice(0, 4).join(' ')}`);
  const why = deriveRationale(events);
  if (why) parts.push(`为什么：${shorten(why, 80)}`);
  if (!parts.length) parts.push(`${events.length} 条事件，无文本可摘`);
  return parts.join('；');
}

/**
 * 「为什么这么选」：从这一段原文里挑带因果/取舍的原话，不调模型、不改写。
 * 抽不到就返回空串——不编。
 */
export function deriveRationale(events, { maxItems = 2, maxChars = 70 } = {}) {
  const cues = ['因为', '所以', '原因是', '要避免', '否则', '宁可', '而不是', '不选', '权衡', '代价是'];
  const fromAssistant = events
    .filter((e) => e.type === 'assistant/message')
    .map((e) => extractText(e.data))
    .filter((t) => !RUNTIME_RE.test(t.slice(0, 1000)));
  const fromUser = events
    .filter((e) => e.type === 'user/message')
    .map((e) => extractText(e.data))
    .filter((t) => !CHECKPOINT_RE.test(t) && !RUNTIME_RE.test(t.slice(0, 1000)));
  const picked = [];
  for (const bucket of [fromAssistant, fromUser]) {
    for (const chunk of bucket) {
      for (const raw of String(chunk ?? '').replace(/\\n/g, '\n').split(/[\n。！？!?；;]/)) {
        const line = raw
          .replace(/\s+/g, ' ')
          .replace(/[*`]+/g, '')
          .trim();
        if (line.length < 6 || line.length > 200) continue;
        if (/【|记忆卡|角色扮演|preset|persona|^\s*-\s|^\[call /.test(line)) continue;
        if (!cues.some((cue) => line.includes(cue))) continue;
        const short = shorten(line, maxChars);
        if (short && !picked.includes(short)) picked.push(short);
        if (picked.length >= maxItems) return picked.join('｜');
      }
    }
  }
  return picked.join('｜');
}

/** 标签：工具名 + 文件路径（结构信息）。 */
export function deriveTags(events) {
  const names = [...new Set(events.filter((e) => e.type === 'assistant/message').flatMap((e) => toolNames(e.data)))];
  return [...names, ...collectPaths(events).slice(0, 6)].slice(0, 10);
}
