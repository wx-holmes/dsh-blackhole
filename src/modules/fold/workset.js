import fs from 'node:fs';
import path from 'node:path';

/**
 * 工作集卡：折叠前把「这一刀碰过什么、为什么这么选」落成一张小卡，存在档案目录旁。
 *
 * 为什么需要：折叠把区间换成摘要后，文件路径/依赖/决策经常一起消失，下一轮要重新找。
 * 这张卡不参与折叠，是一份可直接 read 的稳定线索。
 *
 * 位置：<archiveRoot>/workset/<sid>-<date>-<start>-<end>.md
 * 端口：写文件、返回路径；不读会话、不改上下文。
 */
export function worksetPath(archiveRoot, card) {
  const [from, to] = card.range ?? [];
  const name = `${card.sid}-${card.date}-${from}-${to}.md`.replace(/[\\/:*?"<>|]/g, '_');
  return path.join(archiveRoot, 'workset', name);
}

export function writeWorkset({ archiveRoot, card }) {
  if (!archiveRoot) throw new Error('writeWorkset: archiveRoot 必填');
  const file = worksetPath(archiveRoot, card);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lines = [
    `# 工作集 · ${card.date} · ${card.title}`,
    '',
    `- 会话：${card.sid}`,
    `- 区间：${card.range?.[0]}-${card.range?.[1]}`,
    `- 原文：${card.src ?? '(unknown)'}`,
    `- 卡片：${card.cardId ?? '(unknown)'}`,
    '',
    '## 结构（这一刀碰过的文件）',
    ...(card.structure?.length ? card.structure.map((p) => `- ${p}`) : ['- （没有抽到路径）']),
    '',
    '## 决策（原话）',
    ...(card.rationale ? card.rationale.split('｜').map((x) => `- ${x}`) : ['- （没有抽到因果句）']),
    '',
    '## 摘要',
    card.summary ?? '',
    '',
  ];
  fs.writeFileSync(file, lines.join('\n'), 'utf8');
  return file;
}
