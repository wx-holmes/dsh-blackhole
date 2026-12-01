import fs from 'node:fs';
import path from 'node:path';

export function appendCardIndex({ archiveRoot, card }) {
  fs.mkdirSync(archiveRoot, { recursive: true });
  fs.appendFileSync(path.join(archiveRoot, 'index.jsonl'), `${JSON.stringify(card)}\n`, 'utf8');

  const md = path.join(archiveRoot, '索引.md');
  if (!fs.existsSync(md)) {
    fs.writeFileSync(
      md,
      ['# 上下文索引', '', '> 每行一段被归纳的对话；原文在 src 列，用 recall 取回。', '', '| 日期 | 标题 | 区间 | 为什么 | 原文 |', '|---|---|---|---|---|', ''].join('\n'),
      'utf8'
    );
  }
  const head = fs.readFileSync(md, 'utf8').slice(0, 800);
  const withWhy = head.includes('| 为什么 |');
  const safe = (v) => String(v ?? '').replace(/\|/g, '\\|');
  const why = safe(card.rationale ?? '') || '—';
  const row = withWhy
    ? `| ${card.date} | ${safe(card.title)} | ${card.range[0]}-${card.range[1]} | ${why} | ${card.src} |\n`
    : `| ${card.date} | ${safe(card.title)} | ${card.range[0]}-${card.range[1]} | ${card.src} |\n`;
  fs.appendFileSync(md, row, 'utf8');
}

/** checkpoint 的某一节下的 bullet（用于承接信息）。 */

