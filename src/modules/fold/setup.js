// fold/setup：把原来 constructor 里的状态初始化摘出来（super 留在 core 的 constructor）
import path from 'node:path';
import { ArchiveStore } from '../archive/index.js';
import { resolveFadeConfig } from './fade.js';
import { HORIZON_DEFAULTS } from '../runtime/index.js';
import { trace, sampleFilePath } from './trace.js';

export function setupState(engine, options = {}) {
      engine.archive = new ArchiveStore({
        archiveRoot: options.archiveRoot,
        stateRoot: options.stateRoot,
        pendingTtlMs: options.pendingTtlMs,
      });
      engine.blackhole = { archived: 0, failed: 0, skipped: 0 };
      // 窄段门槛：事件数 < minCompactEvents 或 tokens < minCompactTokens 就不压
      engine.limits = {
        minCompactEvents: Number(options.minCompactEvents ?? 2),
        minCompactTokens: Number(options.minCompactTokens ?? 2000),
        // 单次折叠上限（2026-11-07）：一次摘要调用读不完的段（>35 万 token）会被模型拒绝，
        // 导致「压缩失败 → 会话卡在超长状态」。超了就只折最老的一段，剩下的下一轮再折。
        maxFoldTokens: Number(options.maxFoldTokens ?? 350000),
        // 先剪后折（2026-11-07）：折叠前把这一段里的老工具输出剪成头+尾+标记。
        // 不花模型，摘要要读的 token 直接少三到五成。归档在剪之前，原文不受影响。
        fade: options.fade !== false,
        fadeMinSpanTokens: Number(options.fadeMinSpanTokens ?? 60000),
        fadeConfig: resolveFadeConfig(options),
        // 重复触发（2026-12-01）：重复信息超标就不等 0.6，临时把这一轮的折线降下来。
        // 只影响本次 compactIfNeeded；finally 里还原。
        dedup: {
          enabled: options?.dedup?.enabled !== false,
          minTokens: Number(options?.dedup?.minTokens ?? 30000),
          minRatio: Number(options?.dedup?.minRatio ?? 0.08),
          minSurfaceTokens: Number(options?.dedup?.minSurfaceTokens ?? 120000),
          forcedThreshold: Number(options?.dedup?.forcedThreshold ?? 0.2),
        },
        // 焚化（2026-12-03）：确定性删除已死的工具结果，整条换回执。
        // 默认关闭；开了先 dryRun 记候选，确认无误再 apply。
        cremate: {
          enabled: options?.cremate?.enabled === true,
          dryRun: options?.cremate?.dryRun !== false,
          minBytes: Number(options?.cremate?.minBytes ?? 512),
          maxBlocks: Number(options?.cremate?.maxBlocks ?? 8),
          maxRatio: Number(options?.cremate?.maxRatio ?? 0.15),
          keepRecentRatio: Number(options?.cremate?.keepRecentRatio ?? 0.1),
          // 连续性优先：默认只真删「重复」；重读/过期读要开就写进 applyProofs
          applyProofs: Array.isArray(options?.cremate?.applyProofs) ? options.cremate.applyProofs : ['dup'],
        },
        dedupFade: {
          enabled: options?.dedup?.fadeEnabled !== false,
          minChars: Number(options?.dedup?.fadeMinChars ?? 2000),
          maxBlocks: Number(options?.dedup?.fadeMaxBlocks ?? 16),
          maxRatio: Number(options?.dedup?.fadeMaxRatio ?? 0.35),
          keepRecentRatio: Number(options?.dedup?.fadeKeepRecentRatio ?? 0.2),
        },
      };
      engine._skippedThisCall = 0;
      // 视界实验采样（2026-11-07）：每轮顺手记一行「这个时空当时在多大的盘子里干活」。
      // 零模型调用、只追加文件；按 sampleEveryMs 每时空节流，折叠发生时必记一笔。
      engine.sample = {
        file: sampleFilePath(),
        everyMs: Number(options.sampleEveryMs ?? 60000),
        last: new Map(),
      };
      // 按会话覆盖事件视界（2026-11-08，主人 11:09 点头的选项 1）：
      // 多步协议的时空（QQ 中枢一回复要 2~3 次模型往返，每次都重带整段上下文）
      // 对上下文大小比单步协议敏感得多，所以给它单独一个更低的档位。
      // 配置形状：sessionRatios: { "<session id 或唯一前缀>": 0.5 }
      // 只影响 thresholdRatio/eventHorizon，父类其余行为不变；不匹配就走全局档位。
      engine.sessionRatios = Object.create(null);
      const rawRatios = options.sessionRatios ?? {};
      if (rawRatios && typeof rawRatios === 'object') {
        for (const [key, value] of Object.entries(rawRatios)) {
          const ratio = Number(value);
          const id = String(key ?? '').trim();
          // 只接受 (0,1) 的数；solidifyLine 以上没有意义（折叠永远等不到），直接跳过并留痕。
          if (!id || !Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) {
            if (id) trace(`sessionRatios: 忽略非法档位 ${id}=${value}`);
            continue;
          }
          const ceiling = Number(options.solidifyLine ?? HORIZON_DEFAULTS.solidifyLine) - 0.01;
          const clamped = Math.min(ratio, ceiling);
          engine.sessionRatios[id.toLowerCase()] = clamped;
          if (clamped !== ratio) trace(`sessionRatios: ${id} ${ratio} 超过 solidifyLine，降到 ${clamped.toFixed(2)}`);
        }
      }
      engine._configBeforeOverride = null;
      // 折叠冷却（2026-11-09，主人 02:47 点头）：同一会话在窗口内最多折 N 次，
      // 超了就这一轮不折、等下一轮。治的是「折一段 30k、几分钟就长回来」的追尾——
      // 11-09 实测 1b80e3aa 15 分钟折 5 次，表面一直卡在 353~385k，纯烧摘要。
      // 窗口 0 或次数 0 = 关掉（默认开：10 分钟 2 次）。
      // 不做全局熔断：每个时空自己的节奏不同，一个忙时空不该拖住别人。
      // 2026-11-09 23:40 加固：计数落盘跨重启（今天重载 22 次，每次都把窗口清零，
      // 等于「重启就多给两次」），但**必须配两条放行**，否则会话被拦久了会一路长到硬顶。
      // 放行条件：连续被拦 >= bypassStreak 次，或 tokens 已到硬顶的 bypassHardCap 倍。
      engine.foldGuard = {
        windowMs: Math.max(0, Number(options.foldCooldownMs ?? 600000)),
        max: Math.max(0, Math.trunc(Number(options.foldCooldownMax ?? 2))),
        bypassStreak: Math.max(1, Math.trunc(Number(options.foldBypassStreak ?? 8))),
        bypassHardCap: Math.min(1, Math.max(0.5, Number(options.foldBypassHardCap ?? 0.95))),
        hits: new Map(),
        streak: new Map(),
        persistFile: path.join(engine.archive?.stateRoot ?? '.', 'foldguard.json'),
        loaded: false,
      };
      engine._loadFoldGuard();
      // 合体：往 <stateRoot>/events.jsonl 写器官事件，供书同文读进账本（联动契约 §2.2）。
      // 路径必须与 organ.json 的 events.path 一致；写失败只记 trace，绝不影响压缩。
      // owner：这个 profile 属于哪个项目/时空（合体接入清单 §五②）。黑洞是一个 profile 一实例、
      // 服务所有会话，所以它只能填「整份 profile 的归属」；具体某个会话属于哪个项目，
      // 书同文用自己的白板参与者列表（session id 就在 payload.session 里）反查，不靠黑洞猜。
      engine.events = {
        stateRoot: engine.archive.stateRoot,
        enabled: options.events !== false,
        owner: options.owner == null || options.owner === '' ? null : String(options.owner),
      };
      // 构造完才知道 config 到底解析成什么（这是判断阈值是否生效的第一现场）
      try {
        const c = engine.config ?? {};
        trace(
          `constructor: auto=${c.auto} thresholdRatio=${c.thresholdRatio} retainRatio=${c.retainRatio} ` +
            `retainTokens=${c.retainTokens} headroomTokens=${c.headroomTokens} archiveRoot=${engine.archive?.archiveRoot}`
        );
      } catch (error) {
        trace(`constructor trace failed: ${error?.message ?? error}`);
      }
}
