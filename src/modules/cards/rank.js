/**
 * 卡检索的纯计算层：不碰磁盘，只做「词 → 打分 → 排序」。
 * 端口：rankCards(cards, query, {limit, includeNoise}) -> hits（新数组，不改入参）
 * IO（读 index.jsonl / index.v2.jsonl）在 cards-search.js，保持这里可单独测试。
 */

export function termsOf(query) {
  const raw = String(query ?? '')
    .toLowerCase()
    .split(/[\s,，。；;:：、/\\|()（）\[\]【】"'`]+/)
    .filter((t) => t.length >= 2);
  const out = new Set(raw);
  for (const t of raw) {
    if (/[\u4e00-\u9fff]/.test(t) && t.length >= 4) {
      for (let i = 0; i + 2 <= t.length; i++) out.add(t.slice(i, i + 2));
    }
  }
  return [...out];
}

export function scoreCard(card, terms, queryFlat) {
  const title = String(card.title ?? '').toLowerCase();
  const summary = String(card.summary ?? '').toLowerCase();
  const rationale = String(card.rationale ?? '').toLowerCase();
  const tags = (card.tags ?? []).map((x) => String(x).toLowerCase()).join(' ');
  const src = String(card.src ?? '').toLowerCase();
  let score = 0;
  const hit = [];
  for (const tok of terms) {
    let local = 0;
    if (title.includes(tok)) local += 6;
    if (tags.includes(tok)) local += 4;
    if (rationale.includes(tok)) local += 3;
    if (summary.includes(tok)) local += 2;
    if (src.includes(tok)) local += 1;
    if (local) {
      score += local;
      hit.push(tok);
    }
  }
  if (queryFlat && (title.includes(queryFlat) || summary.includes(queryFlat))) score += 8;
  if (score > 0 && card.date) {
    const days = (Date.now() - new Date(`${card.date}T00:00:00+08:00`).getTime()) / 86400000;
    if (days <= 3) score += 2;
    else if (days <= 14) score += 1;
  }
  return { score, hit, coverage: terms.length ? hit.length / terms.length : 0 };
}

export function rankCards(cards, query, { limit = 8, includeNoise = false } = {}) {
  const trimmed = String(query ?? '').trim();
  const terms = termsOf(trimmed);
  const queryFlat = trimmed.toLowerCase();
  const pool = includeNoise ? cards : cards.filter((c) => c.tier !== 'noise');
  return pool
    .map((card) => ({ card, ...scoreCard(card, terms, queryFlat) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.coverage - a.coverage || b.score - a.score)
    .slice(0, Math.max(1, Math.min(20, Number(limit) || 8)))
    .map(({ card, score, hit, coverage }) => ({
      cardId: card.cardId,
      title: card.title,
      date: card.date,
      range: card.range,
      summary: card.summary,
      rationale: card.rationale,
      structure: card.structure ?? [],
      src: card.src,
      tier: card.tier ?? 'hot',
      score,
      coverage,
      hit,
    }));
}
