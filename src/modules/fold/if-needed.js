// fold/if-needed：要不要折、折哪段（决策层）
// 2026-12-02 从 engine.js 按方法拆出（模块矩阵 B3），逻辑零改动。
import { analyze as analyzeDedup, shouldTriggerDedup, planDuplicatePrune, applyDedupCuts, writeDedupSample, canPruneNow } from './dedup.js';
import { planFoldWindow } from '../cache/index.js';
import { cremateSurface } from './cremate.js';
import { trace } from './trace.js';

export async function compactIfNeeded(engine, agent, trigger, signal) {
      const startedAt = Date.now();
      const session = agent?.session;
      let measurement = null;
      engine._skippedThisCall = 0;
      // 这一轮到底折成了没有：整轮可能以「等段变宽」收场（父类抛 still above threshold），
      // 但中途已经折过一段——那种也必须落一行采样，否则视界实验会漏记真实折叠。
      engine._foldedThisCall = false;
      // 这一轮里成功折了几段：一次 compactIfNeeded 里父类会重试多次，每段各归档一次。
      // 记账要能把「19 轮折叠」和「119 段归档」对上，靠的就是这个数。
      engine._foldSegmentsThisCall = 0;
      engine._lastFold = null;
      engine._dedupForced = false;
      engine._lastDedup = null;
      try {
        trace(`ifNeeded enter: trigger=${trigger} session=${session?.id ?? '?'} aborted=${signal?.aborted}`);

        // 1) 路由目标（拿不到就直接 return null，是最常见的静默分支）
        try {
          const header = session?.requestHeader?.();
          trace(`  header: ${JSON.stringify(header?.config ?? null)}`);
          const rc = session?.requestContext?.();
          trace(`  requestContext: ${JSON.stringify(rc ?? null)}`);
        } catch (error) {
          trace(`  header read failed: ${error?.message ?? error}`);
        }

        // 2) 当前估算占用（measurement 提出 try，视界实验采样要用）
        try {
          const meter = engine.ctx?.tokenMeter;
          measurement = meter?.measure?.(session) ?? null;
          // 缓存一份：真正开始压缩后（父类持锁/写标记）再 measure 会抛，spanStats 就量不到，
          // 2026-11-07 实测 c73c785e 因此一直跳过了收窄逻辑。
          engine._measurement = measurement;
          trace(`  measurement: ${JSON.stringify(measurement ?? null)}`);
        } catch (error) {
          trace(`  measure failed: ${error?.message ?? error}`);
        }

        // 2.5) 焚化（2026-12-03）：确定性删除已死的工具结果，整条换回执。
        // 只删能证明的（重复 / 重读取代 / 过期读），默认 dryRun 只记候选。
        try {
          if (engine.limits?.cremate?.enabled) await cremateSurface({ engine, session, trace });
        } catch (error) {
          trace(`  cremate failed: ${error?.message ?? error}`);
        }

        // 3) 阈值实际取了多少
        try {
          trace(
            `  config: thresholdRatio=${engine.config?.thresholdRatio} retainRatio=${engine.config?.retainRatio} ` +
              `headroomTokens=${engine.config?.headroomTokens} auto=${engine.config?.auto}`
          );
        } catch (error) {
          trace(`  config read failed: ${error?.message ?? error}`);
        }
      } catch {
        /* 观测失败不拦主流程 */
      }

      // 4) 按会话覆盖档位（2026-11-08）：命中就在 engine.config 上临时改阈值，
      //    super 读的是 engine.config，改它才真的让父类按新档位判；finally 里一定还原。
      try {
        const effectiveRatio = engine._ratioFor(session?.id);
        if (effectiveRatio != null) {
          const base = engine.config ?? {};
          if (Number(base.thresholdRatio) !== effectiveRatio) {
            engine._configBeforeOverride = base;
            engine.config = { ...base, thresholdRatio: effectiveRatio, eventHorizon: effectiveRatio };
            trace(`  sessionRatios: ${session?.id} 用 ${effectiveRatio}（全局 ${base.thresholdRatio}）`);
          }
        }
      } catch (error) {
        trace(`  sessionRatios apply failed: ${error?.message ?? error}`);
      }

      // 4.5) 折叠冷却（2026-11-09）：这个会话在窗口内已经折够了，就这一轮不折。
      //     只跳过、不改阈值、不报错——下一轮窗口滑过就自动恢复。
      //     2026-11-09 23:40：计数落盘跨重启；被拦太久或已贴硬顶会放行（见 _foldBlocked）。
      try {
        const guardTokens = Number(measurement?.baseline?.tokens ?? measurement?.tokens ?? 0) || 0;
        let guardWindow = 0;
        try {
          guardWindow = Number(session?.requestContext?.()?.contextWindow ?? 0) || 0;
        } catch (error) {
          guardWindow = 0;
        }
        if (engine._foldBlocked(session?.id, { tokens: guardTokens, windowTokens: guardWindow })) {
          trace(
            `  foldGuard: ${session?.id} 冷却中（${engine.foldGuard.max} 次 / ${engine.foldGuard.windowMs}ms，` +
              `连续第 ${engine.foldGuard.streak.get(session?.id) ?? 0} 次），这一轮不折`
          );
          engine._sampleSurface(session, trigger, measurement, false, Date.now() - startedAt);
          return null;
        }
      } catch (error) {
        trace(`  foldGuard check failed: ${error?.message ?? error}`);
      }

      // 4.6) 重复触发（2026-12-01）：重复信息超标就不等 0.6，本轮临时降折叠线。
      //      主人原话：「不管阈值多少，重复信息达到一定程度就合并且剪掉多余的信息」。
      //      识别在 dedup.js（纯计算）；这里只判断和临时改 engine.config，finally 还原。
      let dedupStats = null;
      try {
        const cfg = engine.limits?.dedup ?? {};
        if (cfg.enabled !== false) {
          const surfaceTokens = Number(measurement?.baseline?.tokens ?? measurement?.tokens ?? 0) || 0;
          if (surfaceTokens >= cfg.minSurfaceTokens) {
            const nodes = engine.nodesOf(session) ?? [];
            const tokenBySeq = new Map(nodes.map((node) => [Number(node?.seq), Number(node?.tokens ?? 0)]));
            const events = nodes
              .map((node) => {
                try {
                  return session?.eventAt?.(Number(node?.seq));
                } catch {
                  return null;
                }
              })
              .filter(Boolean);
            dedupStats = analyzeDedup({ events, tokensOf: (seq) => tokenBySeq.get(Number(seq)) });
            // 折叠窗口顾问（确定性）：只记录「建议从哪开始折」，不改行为。
            try {
              const contextWindow = Number(engine.header?.contextWindow ?? 0) || 1048576;
              const retainTokens = Math.round(contextWindow * Number(engine.config?.retainRatio ?? 0.15));
              const plan = planFoldWindow(
                nodes.map((node) => ({ seq: Number(node?.seq), tokens: Number(node?.tokens ?? 0) })),
                { retainTokens, maxFoldTokens: Number(engine.config?.maxFoldTokens ?? 350000), minEvents: 2 }
              );
              if (!plan.skipped) {
                engine._lastFoldPlan = plan;
                trace(`  cache-policy: 建议窗口 ${plan.start}-${plan.end}（${plan.tokens} tok，${plan.reason}）`);
              }
            } catch (error) {
              trace(`  cache-policy failed: ${error?.message ?? error}`);
            }
            engine._lastDedup = dedupStats;
            const hit = shouldTriggerDedup(dedupStats, cfg);
            trace(
              `  dedup[${session?.id ?? ''}]: dupTokens=${dedupStats.dupTokens} ratio=${(dedupStats.ratio * 100).toFixed(1)}% surface=${surfaceTokens} groups=${dedupStats.groups} hit=${hit}`
            );
            if (hit) {
              // 冷却：剪一次后先歇一会儿，避免连续几轮打断缓存前缀。
              const nowMs = Date.now();
              const lastPruneAt = Number(engine._dedupPruneAt?.[session?.id] ?? 0);
              if (!canPruneNow(lastPruneAt, nowMs, cfg.pruneCooldownMs ?? 600000)) {
                trace(`  dedup: 冷却中（上次剪于 ${new Date(lastPruneAt).toISOString()}），本轮不动`);
              } else {
              // 只剪重复块，不动别的区间：不强制降折叠线，不整段摘要。
              const plan = planDuplicatePrune({
                events,
                tokensOf: (seq) => tokenBySeq.get(Number(seq)) ?? 0,
                minChars: Number(cfg.fadeMinChars ?? 2000),
                maxBlocks: Number(cfg.fadeMaxBlocks ?? 16),
                maxRatio: Number(cfg.fadeMaxRatio ?? 0.35),
                keepRecentRatio: Number(cfg.fadeKeepRecentRatio ?? 0.2),
                nearEnabled: cfg.nearEnabled !== false,
              });
              if (plan.cuts.length) {
                let blocks = null;
                try {
                  const { BlockStore } = await import('../blocks/index.js');
                  blocks = new BlockStore({ stateRoot: engine.archive?.stateRoot });
                } catch (error) {
                  trace(`  dedup store init failed: ${error?.message ?? error}`);
                }
                const applied = applyDedupCuts({
                  session,
                  cuts: plan.cuts,
                  store: blocks,
                  sessionId: session?.id ?? '',
                  nearMaxDiff: Number(cfg.nearMaxDiff ?? 6),
                  trace,
                });
                engine._lastDedupPrune = applied;
                if (applied.removed > 0) {
                  engine._dedupPruneAt = engine._dedupPruneAt ?? {};
                  engine._dedupPruneAt[session?.id] = nowMs;
                }
                trace(
                  `  dedup: 直接剪 ${applied.removed} 块（省 ${applied.charsSaved} 字节），不强制折叠`
                );
                writeDedupSample(
                  path.join(String(engine.archive?.stateRoot ?? 'A:\\dsh-home\\blackhole'), 'state', 'dedup-samples.jsonl'),
                  {
                    ts: Date.now(),
                    session: session?.id ?? '',
                    surface: surfaceTokens,
                    dupTokens: dedupStats.dupTokens,
                    ratio: Number(dedupStats.ratio.toFixed(4)),
                    groups: dedupStats.groups,
                    planned: plan.cuts.length,
                    removed: applied.removed,
                    skippedDiff: applied.skippedDiff ?? 0,
                    charsSaved: applied.charsSaved,
                    seqs: applied.seqs.slice(0, 20),
                  }
                );
              } else {
                trace('  dedup: 命中但没有可整条剪的块（完全重复为空），不动');
              writeDedupSample(
                path.join(String(engine.archive?.stateRoot ?? 'A:\\dsh-home\\blackhole'), 'state', 'dedup-samples.jsonl'),
                { ts: Date.now(), session: session?.id ?? '', surface: surfaceTokens, dupTokens: dedupStats.dupTokens, ratio: Number(dedupStats.ratio.toFixed(4)), groups: dedupStats.groups, planned: 0, removed: 0, charsSaved: 0, seqs: [] }
              );
              }
            }
          }
        }
        }
      } catch (error) {
        trace(`  dedup failed: ${error?.message ?? error}`);
      }

      try {
        const result = await engine.baseCompact(agent, trigger, signal);
        trace(
          `ifNeeded exit: trigger=${trigger} result=${result ? 'COMPACTED' : 'null'} ms=${Date.now() - startedAt}`
        );
        engine._sampleSurface(session, trigger, measurement, result != null || engine._foldedThisCall, Date.now() - startedAt);
        // 真折过才记一笔冷却账（父类返回 null 且本轮没折 = 没花摘要钱）
        if (result != null || engine._foldedThisCall) {
          engine._recordFold(session?.id);
          try {
            engine.experiment?.onFold?.(session?.id, engine._lastFold ?? {});
          } catch (error) {
            trace(`  experiment fold hook failed: ${error?.message ?? error}`);
          }
        }
        return result;
      } catch (error) {
        const message = error?.message ?? String(error);
        // 父类重试用尽后会抛「还是压不下去」。如果这一轮被我们跳过的全是窄段，
        // 那这次的“压不下去”是主动选择（等段变宽），不是故障，不该往上冒。
        if (/not found in surface/i.test(message)) {
          trace(`ifNeeded: 表面已变（陈旧区间），本轮跳过，下一轮重新测量：${message}`);
          engine._sampleSurface(session, trigger, measurement, engine._foldedThisCall, Date.now() - startedAt);
          return null;
        }
        if (engine._skippedThisCall > 0 && /still above threshold/i.test(message)) {
          trace(
            `ifNeeded: ${engine._skippedThisCall} 次窄段跳过，父类报阈值未降，按「等段变宽」处理：${message}`
          );
          engine._sampleSurface(session, trigger, measurement, engine._foldedThisCall, Date.now() - startedAt);
          if (engine._foldedThisCall) engine._recordFold(session?.id);
          return null;
        }
        trace(
          `ifNeeded threw: trigger=${trigger} name=${error?.name} msg=${message} ms=${Date.now() - startedAt}`
        );
        throw error;
      } finally {
        // 无论成功、失败还是抛错，按会话覆盖都要还原——否则下一个时空会继承别人的档位。
        if (engine._configBeforeOverride) {
          engine.config = engine._configBeforeOverride;
          engine._configBeforeOverride = null;
        }
      }
}

export function ratioFor(engine, sessionId) {
      const id = String(sessionId ?? '').toLowerCase();
      if (!id) return null;
      let best = null;
      let bestLen = -1;
      for (const [key, ratio] of Object.entries(engine.sessionRatios ?? {})) {
        if (!key) continue;
        if ((id === key || id.startsWith(key)) && key.length > bestLen) {
          best = ratio;
          bestLen = key.length;
        }
      }
      return best;
}
