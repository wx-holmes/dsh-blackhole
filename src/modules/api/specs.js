// api/specs：黑洞 6 个工具定义（compress/restore/search/cards_search/restore_span/status）
import { BlockStore, DEFAULT_READ_LIMIT } from '../blocks/index.js';
import { searchCards } from '../cards/index.js';
import { ColdStore } from '../coldstore/index.js';
import { EVENT_TYPE, appendEvent } from '../events/index.js';
import { DEFAULT_COLD_STORE, compactionStats, failure, output } from './helpers.js';

export function makeBlockTools(config = {}, engineStatus = null) {
  const engineInfo = typeof engineStatus === 'function' ? engineStatus : () => null;
  const stateRoot = config.stateRoot;
  const prefix = config.toolPrefix == null ? 'bh' : String(config.toolPrefix);
  const name = (base) => (prefix ? `${prefix}_${base}` : base);
  const store = new BlockStore({ stateRoot, blocksRoot: config.blocksRoot });

  return [
    {
      name: name('compress'),
      description:
        '把一段原文压成摘要：原文逐字存到黑洞自己的仓（默认 <stateRoot>/blocks），返回块 id 与摘要，之后可 restore 取回。不依赖外部服务。',
      parameters: {
        type: 'object',
        properties: {
          content: { type: 'string', description: '要压缩的原文' },
          title: { type: 'string', description: '给这块起的名字（默认取首行）' },
          summary: { type: 'string', description: '可选：你自己写好的摘要；不传则用抽取式摘要' },
          source: { type: 'string', description: '来源标记（会话 id / 文件名）' },
          tags: { type: 'array', items: { type: 'string' }, description: '标签，便于以后筛' },
        },
        required: ['content'],
      },
      output,
      timeoutMs: 20000,
      async execute(args = {}) {
        try {
          const meta = store.put({
            content: args.content,
            title: args.title,
            summary: args.summary,
            source: args.source,
            tags: args.tags,
          });
          return { ok: true, ...meta };
        } catch (error) {
          return failure(error);
        }
      },
    },
    {
      name: name('restore'),
      description: '按块 id 取回原文（可分段）。块不存在时返回 ok:false + E_NOT_FOUND，不抛异常。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '块 id（bhb_YYYYMMDD_xxxxxxxx）' },
          offset: { type: 'number', description: '从第几个字符开始（默认 0）' },
          limit: { type: 'number', description: `一次最多取多少字符（默认 ${DEFAULT_READ_LIMIT}）` },
        },
        required: ['id'],
      },
      output,
      timeoutMs: 20000,
      async execute(args = {}) {
        try {
          return { ok: true, ...store.read(args.id, { offset: args.offset, limit: args.limit }) };
        } catch (error) {
          return failure(error);
        }
      },
    },
    {
      name: name('search'),
      description: '在黑洞块库里按关键词搜（标题/摘要/标签计分；full=true 时再扫原文）。返回命中的块 id 与片段。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '关键词，空格分隔多个' },
          limit: { type: 'number', description: '最多几条（默认 8）' },
          full: { type: 'boolean', description: '命中不足时是否扫原文（慢一些）' },
          source: { type: 'string', description: '只看某个来源' },
        },
        required: ['query'],
      },
      output,
      timeoutMs: 30000,
      async execute(args = {}) {
        try {
          const hits = store.search(args.query, { limit: args.limit, full: Boolean(args.full), source: args.source });
          return { ok: true, count: hits.length, hits };
        } catch (error) {
          return failure(error);
        }
      },
    },
    {
      name: name('cards_search'),
      description:
        '在折叠索引卡里按相关性找历史内容（标题/标签/决策/摘要/路径加权，近期略加分），返回卡片摘要与原文路径；要细节再用 read 读 src。默认不搜运行时快照段。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '关键词，空格分隔多个；中文长词会自动补二元组' },
          limit: { type: 'number', description: '最多几条（默认 8，上限 20）' },
          includeNoise: { type: 'boolean', description: '是否连 tier=noise 的运行时快照段一起搜（默认 false）' },
        },
        required: ['query'],
      },
      output,
      timeoutMs: 15000,
      async execute(args = {}) {
        try {
          return searchCards({
            archiveRoot: config.archiveRoot,
            query: args.query,
            limit: args.limit,
            includeNoise: Boolean(args.includeNoise),
          });
        } catch (error) {
          return failure(error);
        }
      },
    },
    {
      name: name('restore_span'),
      description:
        '从冷库（billion-context 原文库吸收进来的归档）按「会话 + seq 区间」取回原文。每片解压后校验 sha256，对不上报 E_CORRUPT。不传 session 时列出冷库里有哪些会话。',
      parameters: {
        type: 'object',
        properties: {
          session: { type: 'string', description: '会话 id 或唯一前缀；省略则列会话清单' },
          from: { type: 'number', description: '起始 seq（含）' },
          to: { type: 'number', description: '结束 seq（含，默认等于 from）' },
          maxChars: { type: 'number', description: '最多返回多少字符（默认不限；给值时可能截断，truncated=true）' },
          query: { type: 'string', description: '可选：这次召回是为了回答什么（写进 recall.hit 事件，便于评测归因）' },
          caller: { type: 'string', description: '可选：调用方名字（如「书同文」「意识」）；插件拿不到调用方身份，只能谁调谁填' },
        },
        required: [],
      },
      output,
      timeoutMs: 30000,
      async execute(args = {}) {
        try {
          const store = new ColdStore({ root: config.coldStoreRoot || DEFAULT_COLD_STORE });
          if (!args.session) {
            const sessions = store.sessions();
            return { ok: true, root: store.root, count: sessions.length, sessions };
          }
          const startedAt = Date.now();
          const span = store.readSpan(args);
          const latencyMs = Date.now() - startedAt;
          // recall.hit（2026-11-08 加，书同文评测口径）：一次取回 = 一次「被用到」。
          // 失败不影响返回；事件丢了也不能让召回失败。
          if (config.stateRoot) {
            try {
              appendEvent(config.stateRoot, {
                type: EVENT_TYPE.RECALL_HIT,
                subject: `召回 ${span.session} ${span.from}-${span.to}`,
                payload: {
                  session: span.session,
                  seqFrom: span.from,
                  seqTo: span.to,
                  query: args.query ?? '',
                  caller: args.caller ?? '',
                  bytes: span.bytes,
                  digest: span.digest,
                  latencyMs,
                  truncated: span.truncated,
                },
              });
            } catch {
              // 事件写不进就算了，召回结果照样返回。
            }
          }
          return { ok: true, latencyMs, ...span };
        } catch (error) {
          return failure(error);
        }
      },
    },
    {
      name: name('status'),
      description:
        '黑洞现状：块仓（块数/占用/丢没丢原文/坏索引）+ 压缩台账（归档/跳过/失败次数、最近归档时间、self 档归档件份数与占用）。只读。',
      parameters: { type: 'object', properties: {} },
      output,
      timeoutMs: 15000,
      async execute() {
        try {
          return { ok: true, ...store.status(), engine: engineInfo(), compaction: compactionStats(config) };
        } catch (error) {
          return failure(error);
        }
      },
    },
  ];
}

/**
 * 把工具挂到 ctx.tools 上。tools 服务没就绪时由调用方用 ctx.inject(['tools']) 包住。
 * 任一工具注册失败只记日志，不影响其余工具，也不影响压缩主链路。
 */
