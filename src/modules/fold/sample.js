// fold/sample：视界实验采样（每轮一行，零模型调用）
// 2026-12-02 从 engine.js 按方法拆出（模块矩阵 B3），逻辑零改动。
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { trace } from './trace.js';

export function sampleSurface(engine, session, trigger, measurement, folded, ms) {
      try {
        const s = engine.sample;
        if (!s?.file) return;
        const id = session?.id ?? 'unknown';
        const now = Date.now();
        const didFold = folded === true;
        const prev = s.last.get(id) ?? 0;
        if (!didFold && now - prev < s.everyMs) return;
        s.last.set(id, now);
        const tokens = Number(measurement?.baseline?.tokens ?? measurement?.tokens ?? 0) || 0;
        const fold = didFold ? engine._lastFold ?? null : null;
        const row = {
          ts: now,
          day: new Date(now + 8 * 3600e3).toISOString().slice(0, 10),
          at: new Date(now + 8 * 3600e3).toISOString().slice(11, 19),
          session: id,
          trigger: String(trigger ?? ''),
          tokens,
          threshold: Number(engine.config?.thresholdRatio ?? 0),
          retain: Number(engine.config?.retainRatio ?? 0),
          folded: didFold,
          foldSegments: didFold ? (engine._foldSegmentsThisCall ?? 0) : 0,
          foldMs: fold?.ms ?? null,
          foldTokens: fold?.tokens ?? null,
          faded: fold?.faded ?? 0,
          charsSaved: fold?.charsSaved ?? 0,
          ms,
        };
        mkdirSync(path.dirname(s.file), { recursive: true });
        appendFileSync(s.file, JSON.stringify(row) + '\n', 'utf8');
      } catch (error) {
        trace(`sample failed: ${error?.message ?? error}`);
      }
}
