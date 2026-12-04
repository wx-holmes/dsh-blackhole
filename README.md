# 黑洞（dsh-blackhole）· 压缩即归档

给长会话做「压缩即归档」的 DSH 插件：上下文涨到**事件视界**时自动压缩，被压掉的原文**逐字**落到本地归档区，同时生成可按会话 / 日期检索的索引；需要时能把原文找回来。

解决的问题很具体：长任务里压缩上下文一定会丢东西，丢了就再也找不回。大多数方案只保证「摘要还在」，黑洞还要保证「原文也在」。

## 它怎么工作

1. **阈值三段**
   - `eventHorizon`（默认 0.6）：上下文占比到这里，开始压缩并归档。
   - `solidifyLine`（默认 0.75）：固化线，过了就不再指望还能压回去。
   - `hardCap`（默认 0.9）：硬上限。
2. **窄段门槛**：`minCompactEvents` / `minCompactTokens`（默认 2 条事件或 2000 token）。前缀太窄时摘要压不小，白烧一次调用还留一份废件，所以先跳过，等它自然变宽。
3. **归档**：被压掉的原文按会话、日期分段写进 `archiveRoot`，文件名带段号与摘要，正文是**逐字原文**，不是再压缩过的版本。
4. **索引**：同目录下 `index.md`（人读）与 `index.jsonl`（机器读）一行一段，记录：哪个会话、哪天、压了哪几段、原文在哪个文件。
5. **找回**：需要旧内容时，从索引查到原文路径，直接读文件。
6. **事件流**：压缩生命周期里追加 `compact.archived` / `compact.skipped` / `archive.failed` 三类事件，别的插件可以按 offset 增量读，接进自己的账本。

## 配置

```yaml
- insert:
    - id: blackhole
      name: dsh-blackhole
      config:
        eventHorizon: 0.6        # 事件视界
        solidifyLine: 0.75       # 固化线
        hardCap: 0.9             # 硬上限
        thresholdRatio: 0.6
        retainRatio: 0.16        # 保留近期内容不压
        archiveRoot: "D:\\archive\\context"   # 原文真源（改成你自己的目录）
        stateRoot: "D:\\archive\\state"       # 插件状态/缓存（可重建）
        pendingTtlMs: 600000
        minCompactEvents: 2
        minCompactTokens: 2000
```

`archiveRoot` 是原文的家，**建议放在你不想丢的盘上**；`stateRoot` 丢了可以重建。

## 安装

1. 把本目录放到你的 dsh profile 能加载的位置（`node_modules/dsh-blackhole`，或插件目录后在 cordis 层里引用）。
2. 在 profile 的层配置里加上面那段 `insert`。
3. 重启 dsh，日志里应出现插件激活。

## 目录结构（archiveRoot 下）

```
archiveRoot/
├── 索引.md            人读索引：会话 / 日期 / 段 / 原文路径
├── index.jsonl       机器读索引：一行一段
├── README.md         归档区规则
└── originals/        原文分段文件（逐字）
```

## 状态与边界

- 0.1.0，自用中；Windows 上跑得最多，其他平台没验证过。
- 只在「压缩」发生时归档，不会主动扫描历史会话。
- 写盘是同步的：宁可慢一点，也不接受「摘要写了、原文没写」。
- 测试：`npm test`（archive / logic / gate / events / pipeline 五组）。

## 想找人帮忙的地方

- 怎么把它做成「别人也能装」的版本：发布流程、跨平台路径处理、以及跟宿主版本升级的兼容策略。
- 归档检索还只有文件索引，想听听有没有更省事的做法。

## 内部结构（2026-12-02 模块矩阵）

src 顶层只剩 `modules/`，10 个模块各有一个 `index.js` 出口，入口与测试只 import 出口：

| 模块 | 管什么 |
|---|---|
| base | 路径、hash（公共程序只存一份） |
| events | 器官事件流（events.jsonl） |
| runtime | 心跳、日轮换、视界 |
| archive | 折叠归档（原文逐字进 self） |
| region | 一段历史 = 归档 + 压缩的范围单位 |
| cards | 索引卡：造卡 / 抽路径 / 检索 / HTTP 口 |
| fold | 压缩：触发、范围、归档、剪枝、淡化、冷却、工作集 |
| coldstore | billion-context 冷库读端 + 倒排索引 |
| blocks | 原文块仓库（bh_compress/bh_restore/bh_search） |
| api | 6 个工具的定义与注册 |

验收：`node --test test/*.test.mjs`（25 条）、`node scripts/selftest.mjs`（5 项）、`node scripts/reuse-audit.mjs`（重复模式与规模）。

## 淡化（先剪后折）与找回

折叠前把过大的工具输出中段剪掉（只动 `tool/result`，原话不动）；原文始终在归档里。标记会写明定位信息：

```
[... 中段已剪：seq 3987 · 折叠 3892-4050 · 2026-12-02；原文 A:\tongwen\self\context\<sid>\2026-12-02\3892-4050.md（读该文件 seq 3987 段可取回） ...]
```

辅助脚本：

| 脚本 | 用途 |
|---|---|
| `scripts/fade-report.mjs` | 看最近几天折叠/淡化省了多少、有没有返工记录 |
| `scripts/where.mjs --session X --seq N` | 按 seq 定位到归档文件与卡片 |
| `scripts/rework-note.mjs "说明"` | 记一条「因为看不到内容又重做」的案例 |
| `scripts/prune-experiment.mjs` / `scripts/fade-experiment.mjs` | 离线量调参收益 |

## 焚化（2026-12-03，吸收记忆焚化工思路）

确定性删除已死的工具结果，整条换成一条回执；只认三种硬证据：

1. 重复：规范化后完全相同，保留第一份
2. 重读取代：同一文件后来被完整重读，旧的那次作废
3. 过期读：读了文件之后又有写入，这次读作废

边界：只动 `tool/result`；单条 ≥512 字节；最多 8 条/轮、不超区间 15%、最后 10% 不动；
默认 `dryRun: true` 只记候选（trace 里的 `cremate:` 行），确认后再改 `dryRun: false` 真正落盘。

回执形如：`[已焚化：seq 123 · 被 seq 456 的写入作废 · 原始输出仍在会话日志…]`

离线测量（793 个归档 / 55,419 条工具结果 / 54.4MB）：可删 7.2MB（13.1%），
其中过期读 8.2%、重读取代 3.1%、重复 1.8%。

### 样本与开闸（2026-12-04）

- 每轮 dry-run 会往 `<stateRoot>/state/cremate-samples.jsonl` 记一行样本（候选数、字节、按证明分类）
- `node scripts/cremate-report.mjs --days 7` 看样本与门槛
- 开闸门槛（稳定优先，不为「可能」冒险）：观察 ≥7 天、样本 ≥200 帧、有候选占比稳定、没有因焚化返工
- 满足后先只开 `applyProofs: ["dup"]`（内容还有活副本，不丢信息）；重读/过期读要另议
