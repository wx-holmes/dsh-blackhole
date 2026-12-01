import fs from 'node:fs';
import path from 'node:path';
import { rankCards, termsOf } from './rank.js';

/**
 * 折叠索引卡的检索：这一层只负责读盘与错误码，打分排序在 cards-rank.js（纯计算）。
 *
 * 端口：
 *   searchCards({ archiveRoot, query, limit, includeNoise }) -> { ok, hits, scanned }
 *
 * 数据源：<archiveRoot>/index.jsonl 与 index.v2.jsonl（回填版）合并，按 cardId 去重，
 * 同 id 优先 v2。noise 段（运行时快照）默认不返回。
 */

export class CardSearchError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CardSearchError';
    this.code = code;
  }
}

export { termsOf };

export function loadCards(archiveRoot) {
  if (!archiveRoot) throw new CardSearchError('E_NO_ROOT', 'archiveRoot 未配置');
  const files = [path.join(archiveRoot, 'index.v2.jsonl'), path.join(archiveRoot, 'index.jsonl')];
  const byId = new Map();
  let scanned = 0;
  for (const file of files) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let card;
      try {
        card = JSON.parse(line);
      } catch {
        continue;
      }
      if (!card?.cardId) continue;
      scanned += 1;
      const prev = byId.get(card.cardId);
      // v2 文件先读：只有还没卡时才落 v1，保证同 id 用新卡
      if (!prev) byId.set(card.cardId, { ...card, _fromV2: file.endsWith('index.v2.jsonl') });
      else if (!prev._fromV2 && file.endsWith('index.v2.jsonl')) byId.set(card.cardId, { ...card, _fromV2: true });
    }
  }
  return { cards: [...byId.values()], scanned };
}

export function searchCards({ archiveRoot, query, limit = 8, includeNoise = false } = {}) {
  const trimmed = String(query ?? '').trim();
  if (!trimmed) throw new CardSearchError('E_EMPTY_QUERY', 'query 不能为空');
  const { cards, scanned } = loadCards(archiveRoot);
  const hits = rankCards(cards, trimmed, { limit, includeNoise });
  return { ok: true, query: trimmed, terms: termsOf(trimmed), scanned, count: hits.length, hits };
}
