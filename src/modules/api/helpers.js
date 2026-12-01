// api/helpers：工具返回壳、失败壳、状态统计（2026-12-02 从 tools.js 拆出）
import fs from 'node:fs';
import path from 'node:path';
import { EVENT_TYPE, eventsPath, readEvents } from '../events/index.js';

const render = (_args, value) => [
  { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) },
];

/** 四个工具共用的输出定义（DSH ToolDefinition 的必填字段）。 */
export const output = { schema: { type: 'object' }, render };

export function failure(error) {
  const code =
    error instanceof BlockStoreError || error instanceof ColdStoreError || error instanceof CardSearchError
      ? error.code
      : 'E_INTERNAL';
  const message = String(error?.message ?? error);
  return { ok: false, code, message };
}

/** 冷库默认位置：与吸收脚本的落点一致；可用 coldStoreRoot 覆盖。 */
export const DEFAULT_COLD_STORE = 'A:\\tongwen\\self\\context\\billion-context\\coldstore';

/**
 * 压缩台账（补 bili 的 acp_status 那个位置）：events 里的归档/跳过/失败计数、
 * 最近一次归档时间，以及 self 档里归档件的份数与占用。
 *
 * 为什么放在 bh_status 里而不是单独开工具：bili 的 acp_status 本质就是「看一眼
 * 压缩跑得怎么样」，黑洞这边状态工具已经承担这个角色，多一个名字只是多占一个名额。
 * 读不到就返回 null —— 统计失败不能拖累状态查询本身。
 */
export function compactionStats(config = {}) {
  const stateRoot = config.stateRoot;
  if (!stateRoot) return null;
  const counts = { archived: 0, skipped: 0, failed: 0 };
  let lastArchivedAt = null;
  for (const event of readEvents(stateRoot)) {
    const type = event?.type;
    if (type === EVENT_TYPE.ARCHIVED) {
      counts.archived += 1;
      if (event.ts) lastArchivedAt = event.ts;
    } else if (type === EVENT_TYPE.SKIPPED) {
      counts.skipped += 1;
    } else if (type === EVENT_TYPE.FAILED) {
      counts.failed += 1;
    }
  }

  let archiveFiles = 0;
  let archiveBytes = 0;
  const root = config.archiveRoot;
  if (root && fs.existsSync(root)) {
    const stack = [root];
    while (stack.length > 0) {
      const dir = stack.pop();
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          stack.push(full);
        } else if (entry.isFile() && entry.name.endsWith('.md') && !entry.name.endsWith('.abandoned')) {
          archiveFiles += 1;
          try {
            archiveBytes += fs.statSync(full).size;
          } catch {
            // 单个文件读不到就跳过：统计是附加信息，不值得为它失败。
          }
        }
      }
    }
  }

  return { ...counts, lastArchivedAt, archiveFiles, archiveBytes, events: eventsPath(stateRoot) };
}

