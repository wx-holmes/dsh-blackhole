// fold/range：范围测量与切点（纯计算）
// 2026-12-02 从 engine.js 按方法拆出（模块矩阵 B3），逻辑零改动。
import { trace } from './trace.js';

export function cutRange(engine, session, start, end, budget) {
      try {
        const nodes = engine.nodesOf(session);
        if (!Array.isArray(nodes) || nodes.length === 0) return null;
        const startIdx = nodes.findIndex((node) => node?.seq === Number(start));
        if (startIdx <= 0) return null;
        // 与宿主完全一致的配平口径（dsh-compaction/tool-pairing）：
        //   assistant/message 的 tool-call 块 +1，tool/result -1，其余 0；
        //   「切在某节点之后」合法 ⟺ 此刻未完成的工具调用数为 0。
        const deltaOf = (seq) => {
          try {
            const event = session?.eventAt?.(seq);
            if (!event) return 0;
            if (event.type === 'tool/result') return -1;
            if (event.type === 'assistant/message') {
              const content = event?.data?.message?.content ?? [];
              return Array.isArray(content)
                ? content.filter((block) => block?.type === 'tool-call').length
                : 0;
            }
            return 0;
          } catch {
            return 0;
          }
        };
        let open = 0;
        for (let i = 0; i < startIdx; i += 1) open += deltaOf(Number(nodes[i]?.seq));
        let acc = 0;
        let boundaries = 0;
        let firstAtOrAfterBudget = null;
        let lastBelowBudget = null;
        for (let i = startIdx; i < nodes.length; i += 1) {
          const seq = Number(nodes[i]?.seq);
          acc += Number(nodes[i]?.tokens ?? 0);
          open += deltaOf(seq);
          if (seq === Number(end)) break; // 走到头也没超预算，不用收窄
          if (open !== 0 || seq === Number(start)) continue;
          boundaries += 1;
          if (acc >= budget) {
            firstAtOrAfterBudget = seq;
            break;
          }
          lastBelowBudget = seq;
        }
        // 预算之后第一个合法边界；没有就退一步，用预算内最后一个合法边界（尽量多折一点，哪怕不够 35 万）。
        const chosen = firstAtOrAfterBudget ?? lastBelowBudget;
        trace(
          `cutRange: start=${start} end=${end} budget=${budget} boundaries=${boundaries} chosen=${chosen ?? 'null'}`
        );
        return chosen ?? null;        return null;
      } catch {
        return null;
      }
}

export function nodesOf(engine, session) {
      try {
        const cached = engine._measurement?.nodes;
        if (Array.isArray(cached) && cached.length > 0) return cached;
        return engine.ctx?.tokenMeter?.measure?.(session)?.nodes ?? null;
      } catch {
        return null;
      }
}

export function spanStats(engine, session, start, end) {
      try {
        const nodes = engine.nodesOf(session);
        if (!Array.isArray(nodes) || nodes.length === 0) return null;
        // surface 是按位置排的，seq 不一定单调（压缩摘要节点带最新 seq 却插在前面），
        // 所以先按位置找两端；找不到才退回数字区间。
        const startIdx = nodes.findIndex((node) => node?.seq === Number(start));
        const endIdx = nodes.findIndex((node) => node?.seq === Number(end));
        const slice =
          startIdx !== -1 && endIdx !== -1 && startIdx <= endIdx
            ? nodes.slice(startIdx, endIdx + 1)
            : nodes.filter((node) => {
                const seq = node?.seq;
                return Number.isFinite(seq) && seq >= start && seq <= end;
              });
        let events = 0;
        let tokens = 0;
        for (const node of slice) {
          events += 1;
          tokens += Number(node?.tokens ?? 0);
        }
        return { events, tokens };
      } catch {
        return null;
      }
}

export function skipReason(engine, span) {
      if (!span) return null;
      if (span.events < engine.limits.minCompactEvents) {
        return `events=${span.events} < ${engine.limits.minCompactEvents}`;
      }
      if (span.tokens < engine.limits.minCompactTokens) {
        return `tokens=${span.tokens} < ${engine.limits.minCompactTokens}`;
      }
      return null;
}
