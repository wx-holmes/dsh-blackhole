/**
 * 黑洞插件入口。
 *
 * 定位：@deepseek-ai/dsh-compaction-basic 的替代品。
 * 只覆盖 compactRegion —— 归档 + 压缩同一段历史，原文逐字进 self。
 *
 * 加载顺序（由 cordis.patch.yml 挂载）：
 *   DSH loader → 本文件 apply() → 动态解析 BasicCompactionEngine → 注册为 ctx.compaction
 *
 * 注意：inject 写的是「提供 compaction 服务所需的宿主依赖」（与 compaction-basic 同），
 * 不能写 ['compaction'] —— 那会等一个自己 apply 之后才注册的服务，永远满足不了。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ArchiveStore } from './src/modules/archive/index.js';
import { spawn } from 'node:child_process';
import { buildBaseConfig, makeBlackholeEngine, trace } from './src/modules/fold/index.js';
import { composeLayout, createExperiment } from './src/modules/layout/index.js';

import { startHeartbeat } from './src/modules/runtime/index.js';
import { refreshDailyHorizon, resolveDailyHorizon } from './src/modules/runtime/index.js';
import { startHttpSearch } from './src/modules/cards/index.js';
import { registerBlockTools } from './src/modules/api/index.js';
import { createWorksetPrompt } from './src/modules/fold/index.js';

export const name = 'dsh-blackhole';

/**
 * 依赖：
 * - llm / tokenMeter / sessions：父类 BasicCompactionEngine 需要的宿主服务。
 * - tools：块仓工具要挂上去。2026-11-06 实测：在 apply 里再 ctx.inject(['tools'], cb)
 *   拿到的 scope 上 tools 是空的，注册静默落空（trace 只有 `block tools registered: (none)`）；
 *   照 tongwen 的写法「inject 里声明 + apply 里直接 ctx.tools.register」才真挂得上。
 */
export const inject = ['llm', 'tokenMeter', 'sessions', 'tools', 'systemPrompt'];

export async function apply(ctx, config = {}) {
  trace(`apply enter: config=${JSON.stringify(config)}`);

  // 视界实验的日轮换（2026-11-07）：按当天日期挑档位，覆盖静态的 thresholdRatio / eventHorizon。
  // 放在最前面：baseConfig 和引擎都从这里的 config 取值，晚一步就会一份新一份旧。
  let rotationInfo = null;
  try {
    const rotation = resolveDailyHorizon(config, new Date(), { solidifyLine: config.solidifyLine });
    if (rotation) {
      rotationInfo = rotation;
      config = { ...config, thresholdRatio: rotation.ratio, eventHorizon: rotation.ratio };
      trace(
        `apply: dailyHorizon ${rotation.day} → ${rotation.ratio}` +
          ` (第 ${rotation.dayIndex + 1}/${rotation.plan.length} 档，start ${rotation.start}${rotation.clamped ? '，已夹到固化线下方' : ''})`
      );
    } else if (config.dailyHorizon) {
      trace(`apply: dailyHorizon 存在但今天不生效（start=${config.dailyHorizon?.start}）`);
    }
  } catch (error) {
    trace(`apply: dailyHorizon FAILED ${error?.message ?? error}`);
  }

  // 跨零点自动换档（2026-11-08 03:20 补）：apply 只算一次，00:00 之后不会自己变。
  // 实测坑：当天 0.7 等到 01:17 重启才生效，头 77 分钟还在跑 0.28。
  // 这里每 60 秒按「现在」重算一次，变了就改 config 并留一行 trace。
  try {
    const tick = setInterval(() => {
      try {
        const r = refreshDailyHorizon(config, new Date(), { solidifyLine: config.solidifyLine });
        if (r.changed) {
          trace(`apply: dailyHorizon 换档 ${r.previous} → ${r.ratio}（${r.info?.day}，不重启也生效）`);
        }
      } catch (error) {
        trace(`dailyHorizon tick FAILED ${error?.message ?? error}`);
      }
    }, 60_000);
    tick.unref?.();
    ctx?.effect?.(() => () => clearInterval(tick));
  } catch (error) {
    trace(`apply: dailyHorizon tick 起不来 ${error?.message ?? error}`);
  }

  let Base;
  try {
    ({ default: Base } = await import('@deepseek-ai/dsh-compaction-basic'));
    trace(`apply: Base resolved: ${typeof Base} ${Base?.name ?? ''}`);
  } catch (error) {
    ctx?.logger?.warn?.(
      `blackhole: 解析 @deepseek-ai/dsh-compaction-basic 失败，暂不接管压缩（原文归档保持离线可用）：${error?.message ?? error}`
    );
    trace(`apply: Base resolve FAILED ${error?.message ?? error}`);
    return;
  }

  // 启动恢复：超时 pending 转 abandoned（原文保留），已提交的补清理
  try {
    const store = new ArchiveStore(config);
    const recovered = store.recover();
    trace(`apply: recover committed=${recovered.committed} abandoned=${recovered.abandoned}`);
    if (recovered.abandoned || recovered.committed) {
      ctx?.logger?.info?.(`blackhole: 启动恢复 committed=${recovered.committed} abandoned=${recovered.abandoned}`);
    }
  } catch (error) {
    ctx?.logger?.warn?.(`blackhole: 启动恢复失败（不影响压缩）：${error?.message ?? error}`);
    trace(`apply: recover FAILED ${error?.message ?? error}`);
  }

  // 关键坑（2026-11-05 实测）：BasicCompactionEngine 的 resolveConfig 用 validateKeys 白名单校验，
  // 遇到不认识的键直接抛 `BasicCompactionConfig: unknown key "..."`。黑洞自己的
  // eventHorizon / solidifyLine / hardCap / archiveRoot / stateRoot / pendingTtlMs
  // 以及窄段门槛 minCompactEvents / minCompactTokens、合体字段 events / owner
  // 必须先剥掉再交给父类，否则 Engine 构造抛错、compaction 服务静默没人提供，
  // 表面看「插件 active」但永远不压缩。
  // 2026-12-05：引擎启动状态。ctx.plugin 是延迟实例化，结果只能异步拿；
  // 记下来给 load.json / bh_status / 自检读（事故：构造失败时插件看起来全绿）。
  const engineStatus = { ok: null, error: null, at: null, checkedAt: null };
  let layoutExperiment = null;

  const BLACKHOLE_ONLY_KEYS = new Set([
    'eventHorizon',
    'solidifyLine',
    'hardCap',
    'archiveRoot',
    'stateRoot',
    'pendingTtlMs',
    'minCompactEvents',
    'minCompactTokens',
    'maxFoldTokens',
    'fadeTailChars',
    'fadeHeadChars',
    'fadeMinChars',
    'fadeMinSpanTokens',
    'fade',
    'events',
    'owner',
    // A 段（2026-11-06）：块仓与工具前缀——同属黑洞自己的配置，父类不认识
    'blocksRoot',
    'toolPrefix',
    // 视界实验采样（2026-11-07）：同样是黑洞自己的键，父类不认识
    'sampleEveryMs',
    'sampleFile',
    // 冷库（2026-11-07）：billion-context 原文库吸收后的读端目录，父类不认识
    'coldStoreRoot',
    // 按天轮换事件视界（视界实验）——父类不认识
    'dailyHorizon',
    // 按会话覆盖事件视界（2026-11-08，QQ 中枢多步协议单列）——父类不认识
    'sessionRatios',
    // 检索口（2026-12-01）：只读 HTTP 能力，给枢纽的 http 入口用；父类不认识
    'httpSearch',
    // 重复触发（2026-12-01）：重复信息超标就提前折；父类不认识
    'dedup',
    // 焚化（2026-12-03）：确定性删除死工具结果，父类不认识。
    // 2026-12-05：漏了这一行，父类 validateKeys 抛 unknown key "cremate"，
    // 引擎构造失败但 ctx.plugin 是延迟执行、异常被吞，表现成「插件活着但不压缩」。
    'cremate',
    // 折叠冷却（2026-11-09，治忙时空追尾折叠）——父类不认识
    'foldCooldownMs',
    'foldCooldownMax',
    // 冷却的两条放行（2026-11-09 23:40：计数落盘后必须留这个口子，否则会憋到硬顶）
    'foldBypassStreak',
    'foldBypassHardCap',
  ]);
  // 2026-12-05：以父类 schema 为准拆配置；BlackholeOnlyKeys 只在 schema 拿不到时兜底。
  const split = buildBaseConfig(config, { Base, BlackholeOnlyKeys: BLACKHOLE_ONLY_KEYS });
  const baseConfig = split.baseConfig;
  if (!split.parentKeys) trace('apply: 父类 Config.dict 不可用，退回黑名单过滤');
  trace(`apply: baseConfig=${JSON.stringify(baseConfig)}`);
  if (split.dropped.length) trace(`apply: 留在黑洞（父类不认）的键: ${split.dropped.join(', ')}`);

  const Engine = makeBlackholeEngine(Base, config);
  try {
    // 2026-12-05：ctx.plugin 是延迟实例化，构造异常同步 catch 抓不到；
    // 挂一个失败回调把真实原因落进 trace（不要 await，否则 entry 会一起挂）。
    const started = ctx.plugin(Engine, baseConfig);
    const settleEngineStatus = () => {
      try {
        const service = ctx.get?.('compaction');
        if (service instanceof Engine) {
          service.experiment = layoutExperiment;
          engineStatus.ok = true;
          engineStatus.at = new Date().toISOString();
        } else {
          engineStatus.ok = false;
          engineStatus.error = 'compaction 服务不是本引擎（未注册或被别的实现占用）';
          trace(`apply: Engine 自检失败：${engineStatus.error}`);
        }
      } catch (error) {
        engineStatus.ok = false;
        engineStatus.error = `读 compaction 服务失败：${error?.message ?? error}`;
        trace(`apply: Engine 自检失败：${engineStatus.error}`);
      }
      engineStatus.checkedAt = new Date().toISOString();
    };
    Promise.resolve(started).then(settleEngineStatus, (error) => {
      engineStatus.ok = false;
      engineStatus.error = String(error?.message ?? error);
      engineStatus.checkedAt = new Date().toISOString();
      trace(`apply: Engine 启动失败 ${engineStatus.error}`);
    });
    trace('apply: ctx.plugin(Engine) OK');
  } catch (error) {
    trace(`apply: ctx.plugin(Engine) THREW ${error?.message ?? error}`);
    throw error;
  }

  // 工作集注入（2026-12-01）：折叠后把上次折叠碰过的结构放进系统提示。
  // 这块归黑洞自己：折叠是它做的，注入口也该它负责，不靠意识插件。
  try {
    const promptStateRoot = config.stateRoot ?? 'A:\\dsh-home\\blackhole';
    const worksetPrompt = createWorksetPrompt({ stateRoot: promptStateRoot });
    let disposer = null;
    try {
      disposer = ctx.systemPrompt?.context?.({ name: 'blackhole-workset', order: 940, text: worksetPrompt });
    } catch (firstError) {
      disposer = ctx.systemPrompt?.section?.({ name: 'blackhole-workset', order: 940, text: worksetPrompt });
    }
    if (typeof disposer === 'function') ctx.effect(() => disposer);
    trace('apply: workset prompt registered');

    // 定向实验开关（2026-12-05）：约束段只在 armed 时出现在提示里；
    // 目标会话折叠够 N 次 → 自动关 + 写样本 + 站台叫醒。
    try {
      const layoutConfig = config.layout ?? {};
      const sampleFile = layoutConfig.sampleFile ?? path.join(String(config.stateRoot ?? 'A:\\dsh-home\\blackhole'), 'state', 'layout-experiment.jsonl');
      const wakeTo = String(layoutConfig.wakeTo ?? '');
      layoutExperiment = createExperiment({
        config: { ...layoutConfig, sampleFile },
        trace,
        onWake: (msg) => {
          if (!wakeTo) return;
          try {
            spawn(process.execPath, ['A:\\tools\\wormhole\\bin\\deliver.mjs', '--to', wakeTo, '--category', 'notice', '--text', msg], { detached: true, stdio: 'ignore' }).unref();
          } catch (error) {
            trace(`实验叫醒 spawn 失败：${error?.message ?? error}`);
          }
        },
      });
      const constraints = Array.isArray(layoutConfig.constraints) ? layoutConfig.constraints : [];
      const text = composeLayout({ constraints }).find((s) => s.name === 'blackhole:layout-constraints')?.text ?? '';
      if (text) {
        let dispose = null;
        try {
          dispose = ctx.systemPrompt?.context?.({ name: 'blackhole:layout-constraints', order: 50, text: () => layoutExperiment.text(text) });
        } catch (firstError) {
          dispose = ctx.systemPrompt?.section?.({ name: 'blackhole:layout-constraints', order: 50, text: () => layoutExperiment.text(text) });
        }
        if (typeof dispose === 'function') ctx.effect(() => dispose);
        trace('apply: layout 约束段已注册（实验开关控制）');
      }
    } catch (error) {
      trace(`apply: layout 实验初始化失败 ${error?.message ?? error}`);
    }
  } catch (error) {
    trace(`apply: workset prompt FAILED ${error?.message ?? error}`);
  }

  // 心插头（2026-11-07）：trace.log 只在压缩活动时写，夜里空闲会被判「半死」；
  // 心跳必须是定时无条件重写的文件，所以单独起一个 60 秒定时器写 state/heartbeat.json。
  try {
    const beat = startHeartbeat({ stateRoot: config.stateRoot ?? 'A:\\dsh-home\\blackhole' });
    trace(`apply: heartbeat → ${beat.file}`);
    ctx?.effect?.(() => () => beat.stop());
  } catch (error) {
    trace(`apply: heartbeat FAILED ${error?.message ?? error}`);
  }

  // A 段（2026-11-06）：黑洞自己的块仓 + 压缩工具。
  // tools 服务可能在 apply 时还没加载完，所以用 inject 等它就绪；
  // 注册失败只记日志——压缩主链路不依赖工具。
  let registeredTools = [];
  try {
    const registered = registerBlockTools(ctx, config, ctx?.logger, () => ({ ...engineStatus }));
    registeredTools = registered;
    trace(`apply: block tools registered: ${registered.join(', ') || '(none)'}`);
  } catch (error) {
    trace(`apply: block tools FAILED ${error?.message ?? error}`);
  }

  // 检索口（2026-12-01）：枢纽的只读能力只认 file / http，所以卡检索挂一个本地 HTTP 口，
  // organ.json 用 http 能力指过来。端口冲突/启动失败只记日志，不影响压缩主链路。
  let searchServer = null;
  try {
    const cfg = config.httpSearch ?? {};
    if (cfg.enabled !== false) {
      searchServer = startHttpSearch({
        archiveRoot: config.archiveRoot ?? 'A:\\tongwen\\self\\context',
        host: cfg.host ?? '127.0.0.1',
        port: Number(cfg.port ?? 18788),
        logger: ctx?.logger,
      });
      ctx?.effect?.(() => () => searchServer.close());
      trace(`apply: cards search http → ${searchServer.url ?? '(starting)'}`);
    } else {
      trace('apply: cards search http disabled');
    }
  } catch (error) {
    trace(`apply: cards search http FAILED ${error?.message ?? error}`);
  }

  // 载入标记（2026-11-10 21:30）：trace.log 会轮转，自检不能只靠日志里找「apply/注册」行。
  // 起因：今天 02:57 日志换文件后，preflight 三条「加载/工具/日轮换」全变假红灯（插件其实活得好好的）。
  // 每次 apply 完写一份 state/load.json，自检优先读它；日志只在标记缺失时兜底。
  try {
    const stateRoot = config.stateRoot ?? 'A:\\dsh-home\\blackhole';
    mkdirSync(stateRoot, { recursive: true });
    let version = 'unknown';
    try {
      version = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version ?? 'unknown';
    } catch {
      /* 版本读不到不影响加载标记 */
    }
    const marker = {
      at: new Date().toISOString(),
      version,
      tools: registeredTools,
      dailyHorizon: rotationInfo
        ? {
            day: rotationInfo.day,
            ratio: rotationInfo.ratio,
            start: rotationInfo.start,
            dayIndex: rotationInfo.dayIndex,
            total: rotationInfo.plan?.length ?? null,
            clamped: Boolean(rotationInfo.clamped),
          }
        : null,
      thresholdRatio: config.thresholdRatio ?? null,
      searchHttp: searchServer
        ? `http://${config.httpSearch?.host ?? '127.0.0.1'}:${Number(config.httpSearch?.port ?? 18788)}`
        : null,
      trace: process.env.BLACKHOLE_TRACE ?? null,
      engine: { ...engineStatus },
    };
    const markerPath = path.join(stateRoot, 'load.json');
    writeFileSync(markerPath, JSON.stringify(marker, null, 2), 'utf8');
    // 引擎是延迟构造的：等状态落定后再补写一次 load.json（自检靠这个字段）。
    const patchEngineStatus = () => {
      try {
        if (engineStatus.ok === null) return;
        const current = JSON.parse(readFileSync(markerPath, 'utf8'));
        current.engine = { ...engineStatus };
        writeFileSync(markerPath, JSON.stringify(current, null, 2), 'utf8');
      } catch {
        /* 补写失败不影响主流程，下一次 apply 会覆盖 */
      }
    };
    for (const delay of [300, 2000]) {
      const timer = setTimeout(patchEngineStatus, delay);
      timer.unref?.();
      ctx?.effect?.(() => () => clearTimeout(timer));
    }
  } catch (error) {
    trace(`apply: load marker FAILED ${error?.message ?? error}`);
  }
}





