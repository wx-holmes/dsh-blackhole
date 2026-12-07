// fold/compact-region：归档 → 父类压缩 → commit → 卡/工作集/剪枝/淡化
// 2026-12-02 从 engine.js 按方法拆出（模块矩阵 B3），逻辑零改动。
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { appendCardIndex } from '../cards/index.js';
import { writeWorkset } from './workset.js';
import { EVENT_TYPE } from '../events/index.js';
import { commitRegion, stageRegion, today } from '../region/index.js';
import { fadeRange, pruneDuplicates } from './fade.js';
import { trace } from './trace.js';

export async function compactRegion(engine, start, end, agent, signal) {
      const session = agent?.session;
      trace(`compactRegion enter: ${start}..${end} session=${session?.id ?? '?'}`);

      // 先量宽窄：太窄的段连归档都不做，等它变宽；太宽的先收窄（见 cutRange）
      let foldEnd = end;
      let span = session ? engine.spanStats(session, start, end) : null;
      if (span && span.tokens > engine.limits.maxFoldTokens) {
        const cut = engine.cutRange(session, start, end, engine.limits.maxFoldTokens);
        if (cut != null && cut !== end) {
          foldEnd = cut;
          trace(
            `compactRegion narrow: ${start}..${end} tokens=${span.tokens} > ${engine.limits.maxFoldTokens} → ${start}..${cut}`
          );
          span = session ? engine.spanStats(session, start, foldEnd) : span;
        }
      }
      trace(
        `compactRegion span: ${start}..${foldEnd} events=${span?.events ?? 'null'} tokens=${span?.tokens ?? 'null'}`
      );
      const skip = engine.skipReason(span);
      if (skip) {
        engine.blackhole.skipped += 1;
        engine._skippedThisCall += 1;
        trace(
          `compactRegion skip: ${start}..${foldEnd} events=${span?.events ?? '?'} tokens=${span?.tokens ?? '?'} reason=${skip}`
        );
        engine.emitEvent({
          type: EVENT_TYPE.SKIPPED,
          severity: 'info',
          subject: `窄段跳过 ${start}-${foldEnd}`,
          payload: {
            session: session?.id ?? null,
            start,
            end: foldEnd,
            events: span?.events ?? null,
            tokens: span?.tokens ?? null,
            reason: skip,
          },
        });
        return null;
      }

      let staged = null;

      if (session) {
        try {
          staged = stageRegion(engine.archive, { session, start, end: foldEnd });
          // 这一段之前已经完整归档过（幂等复用）→ 不重复提交
          if (staged && staged.record.state === 'committed') staged = null;
          trace(`  staged: ${staged ? staged.record.key : 'none'}`);
        } catch (error) {
          engine.ctx?.logger?.warn?.(`blackhole: 归档 staging 失败（不阻塞压缩）：${error?.message ?? error}`);
          trace(`  staging failed: ${error?.message ?? error}`);
          staged = null;
        }
      }

      // 重复剪枝（2026-12-01）：完全重复的工具输出只留第一份，其余换成指针。
      // 原文在上一段已经归档，剪的只是会话里那份。
      let dedupPruned = null;
      if (engine.limits.dedupFade?.enabled) {
        dedupPruned = pruneDuplicates({
          session,
          start,
          end: foldEnd,
          meter: engine.ctx?.tokenMeter,
          config: engine.limits.dedupFade,
          archiveHint: `${start}-${foldEnd}`,
          trace,
        });
        if (dedupPruned.pruned > 0) {
          trace(
            `  dedup-pruned: blocks=${dedupPruned.pruned} charsSaved=${dedupPruned.charsSaved} seqs=${dedupPruned.seqs.join(',')}`
          );
          span = engine.spanStats(session, start, foldEnd) ?? span;
        }
      }

      // 原文已归档，下面这一刀只剪「给摘要器看的那一份」
      let faded = null;
      if (engine.limits.fade && span && span.tokens >= engine.limits.fadeMinSpanTokens) {
        const fadeStart = Date.now();
        faded = fadeRange({
          session,
          start,
          end: foldEnd,
          meter: engine.ctx?.tokenMeter,
          config: engine.limits.fadeConfig,
          trace,
        });
        if (faded.faded > 0) {
          trace(
            `  faded: events=${faded.faded} chars=${faded.charsBefore}→${faded.charsAfter} ms=${Date.now() - fadeStart}`
          );
          span = engine.spanStats(session, start, foldEnd) ?? span;
        }
      }
      const foldStart = Date.now();

      try {
        const result = await engine.baseCompactRegion(start, foldEnd, agent, signal);
        if (staged) {
          const { committed, card } = commitRegion(engine.archive, staged);
          appendCardIndex({ archiveRoot: engine.archive.archiveRoot, card });
          let worksetPath = null;
          try {
            worksetPath = writeWorkset({ archiveRoot: engine.archive.archiveRoot, card });
            trace(`  workset: ${worksetPath}`);
            // 注入用摘要（2026-12-01）：按会话写一小份，供 workset-prompt 每轮读取。
            try {
              const digestDir = path.join(engine.archive.stateRoot, 'state', 'workset');
              mkdirSync(digestDir, { recursive: true });
              // 2026-12-07 回退（主人：没有连续性数据就不收到 250）：结构最多 6 条、决策最多 3 条、
              // 上限回到 700；路径只留末两段控制体积，原文指针必留。
              const shortPath = (p) => String(p).split(/[\\/]/).filter(Boolean).slice(-2).join('/');
              const structure = (card?.structure ?? []).slice(0, 6).map(shortPath).join('｜');
              const decisions = String(card?.rationale ?? '')
                .split('｜')
                .slice(0, 3)
                .map((d) => d.slice(0, 28))
                .join('｜');
              const headLine = `# 上次折叠 ${card?.date ?? ''} ${start}-${foldEnd}`;
              const srcLine = card?.src ? `- 原文 ${card.src}` : '';
              const maxBody = Math.max(0, 700 - headLine.length - 1 - (srcLine ? srcLine.length + 1 : 0));
              let bodyLine = `- 结构 ${structure}${decisions ? `
- 决策 ${decisions}` : ''}`;
              if (bodyLine.length > maxBody) {
                const structOnly = `- 结构 ${structure}`;
                bodyLine = structOnly.length <= maxBody ? structOnly : `- 结构 ${structure.slice(0, Math.max(6, maxBody - 5))}`;
              }
              const digest = [headLine, bodyLine, srcLine].filter(Boolean).join('\n').slice(0, 700);
              writeFileSync(path.join(digestDir, `${session?.id}.md`), digest, 'utf8');
            } catch (digestError) {
              trace(`  workset digest failed: ${digestError?.message ?? digestError}`);
            }
          } catch (error) {
            engine.ctx?.logger?.warn?.(`blackhole: 工作集卡写入失败（不阻塞压缩）：${error?.message ?? error}`);
          }
          engine.blackhole.archived += 1;
          trace(`  committed+card: ${card?.title ?? '?'}`);
          engine.emitEvent({
            type: EVENT_TYPE.ARCHIVED,
            severity: 'info',
            subject: `压缩归档 ${start}-${foldEnd}`,
            payload: {
              session: session?.id ?? null,
              start,
              end: foldEnd,
              events: staged.events?.length ?? null,
              cardId: card?.cardId ?? card?.id ?? null,
              title: card?.title ?? null,
              archive: committed?.finalPath ?? null,
              workset: worksetPath,
              dedup: engine._lastDedup
                ? { dupTokens: engine._lastDedup.dupTokens, ratio: Number(engine._lastDedup.ratio.toFixed(3)), groups: engine._lastDedup.groups }
                : null,
              pruned: dedupPruned ? { blocks: dedupPruned.pruned, charsSaved: dedupPruned.charsSaved } : null,
              faded: faded ? { blocks: faded.faded, charsSaved: faded.charsBefore - faded.charsAfter } : null,
            },
          });
        }
        engine._lastFold = {
          ms: Date.now() - foldStart,
          tokens: span?.tokens ?? null,
          faded: faded?.faded ?? 0,
          charsSaved: faded ? faded.charsBefore - faded.charsAfter : 0,
        };
        engine._foldedThisCall = true;
        engine._foldSegmentsThisCall = (engine._foldSegmentsThisCall ?? 0) + 1;
        trace(
          `compactRegion exit: ${start}..${foldEnd} OK archived=${engine.blackhole.archived} foldMs=${engine._lastFold.ms} tokens=${engine._lastFold.tokens} faded=${engine._lastFold.faded}`
        );
        return result;
      } catch (error) {
        const message = error?.message ?? String(error);
        const abandoned = staged ? engine.archive.abandon(staged.record.key, message) : null;
        if (staged) engine.blackhole.failed += 1;
        trace(`compactRegion exit: ${start}..${end} FAILED ${message}`);
        engine.emitEvent({
          type: EVENT_TYPE.FAILED,
          severity: 'warn',
          subject: `压缩失败 ${start}-${end}`,
          payload: {
            session: session?.id ?? null,
            start,
            end,
            error: String(message).slice(0, 500),
            abandoned: Boolean(abandoned),
            archive: abandoned?.abandonedPath ?? null,
          },
        });
        throw error;
      }
}
