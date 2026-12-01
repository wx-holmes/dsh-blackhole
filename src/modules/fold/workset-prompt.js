import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * 把「上次折叠的工作集」注入系统提示（2026-12-01）。
 *
 * 为什么不靠意识插件：折叠/归档本来就是黑洞自己的地盘，注入也该自己负责。
 * 引擎每次折叠成功会把一张小摘要写到 <stateRoot>/state/workset/<会话>.md，
 * 这里按当前会话读它，每轮注入一小段（≤700 字）；没折过就返回空，等于没注入。
 *
 * 端口：createWorksetPrompt({ stateRoot }) -> (assembly) => string
 */
export function createWorksetPrompt({ stateRoot, maxChars = 700 } = {}) {
  const cache = new Map(); // file → { mtimeMs, text }

  return function worksetPrompt(assembly) {
    try {
      const sid = assembly?.agent?.session?.id;
      if (!sid || !stateRoot) return '';
      const file = path.join(stateRoot, 'state', 'workset', `${sid}.md`);
      const st = statSync(file);
      const hit = cache.get(file);
      if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.text;
      const raw = readFileSync(file, 'utf8').trim();
      const text = raw.length > maxChars ? `${raw.slice(0, maxChars)}…` : raw;
      cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, text });
      return text;
    } catch {
      return '';
    }
  };
}

