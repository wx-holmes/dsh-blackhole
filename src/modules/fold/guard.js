// fold/guard：折叠冷却的计数与放行（落盘跨重启）
// 2026-12-02 从 engine.js 按方法拆出（模块矩阵 B3），逻辑零改动。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { HORIZON_DEFAULTS } from '../runtime/index.js';
import { trace } from './trace.js';

export function loadFoldGuard(engine) {
      const g = engine.foldGuard;
      if (!g || g.windowMs <= 0 || g.max <= 0 || !g.persistFile) return;
      try {
        if (!existsSync(g.persistFile)) return;
        const raw = JSON.parse(readFileSync(g.persistFile, 'utf8'));
        if (raw?.windowMs !== g.windowMs || raw?.max !== g.max) {
          trace(`foldGuard: 落盘配置 ${raw?.windowMs}/${raw?.max} 与当前 ${g.windowMs}/${g.max} 不符，忽略旧账`);
          return;
        }
        const now = Date.now();
        let kept = 0;
        for (const [id, list] of Object.entries(raw?.hits ?? {})) {
          if (!id || !Array.isArray(list)) continue;
          const hits = list.map(Number).filter((ts) => Number.isFinite(ts) && now - ts < g.windowMs).slice(-32);
          if (hits.length) {
            g.hits.set(id, hits);
            kept += 1;
          }
        }
        for (const [id, n] of Object.entries(raw?.streak ?? {})) {
          const v = Math.trunc(Number(n));
          if (id && Number.isFinite(v) && v > 0) g.streak.set(id, v);
        }
        g.loaded = true;
        trace(`foldGuard: 载入 ${kept} 个会话的窗口计数（跨重启续账）`);
      } catch (error) {
        trace(`foldGuard: 载入失败（按空账跑）${error?.message ?? error}`);
      }
}

export function persistFoldGuard(engine) {
      const g = engine.foldGuard;
      if (!g || g.windowMs <= 0 || g.max <= 0 || !g.persistFile) return;
      try {
        const hits = {};
        for (const [id, list] of g.hits) if (Array.isArray(list) && list.length) hits[id] = list.slice(-32);
        const streak = {};
        for (const [id, n] of g.streak) if (n > 0) streak[id] = n;
        mkdirSync(path.dirname(g.persistFile), { recursive: true });
        writeFileSync(
          g.persistFile,
          JSON.stringify({ v: 1, windowMs: g.windowMs, max: g.max, savedAt: Date.now(), hits, streak }),
          'utf8'
        );
      } catch (error) {
        trace(`foldGuard: 落盘失败 ${error?.message ?? error}`);
      }
}

export function foldBlocked(engine, sessionId, { tokens = 0, windowTokens = 0 } = {}) {
      const g = engine.foldGuard;
      if (!g || g.windowMs <= 0 || g.max <= 0) return false;
      const id = String(sessionId ?? '');
      if (!id) return false;
      const now = Date.now();
      const hits = (g.hits.get(id) ?? []).filter((ts) => now - ts < g.windowMs);
      if (hits.length === 0) {
        g.hits.delete(id);
        g.streak.delete(id);
        return false;
      }
      g.hits.set(id, hits);
      if (hits.length < g.max) {
        g.streak.delete(id);
        return false;
      }

      const streak = (g.streak.get(id) ?? 0) + 1;
      g.streak.set(id, streak);
      const hardCap = Number(engine.config?.hardCap ?? HORIZON_DEFAULTS.hardCap);
      const capTokens = windowTokens > 0 ? Math.round(windowTokens * hardCap * g.bypassHardCap) : 0;
      const byTokens = capTokens > 0 && tokens >= capTokens;
      const byStreak = streak >= g.bypassStreak;
      if (byTokens || byStreak) {
        trace(
          `  foldGuard: ${id} 放行（连续被拦 ${streak} 次 / tokens=${tokens}` +
            `${capTokens ? ` ≥ ${capTokens}` : ''}）——宁可多折一次，也不憋到硬顶`
        );
        g.hits.delete(id);
        g.streak.delete(id);
        engine._persistFoldGuard();
        return false;
      }
      engine._persistFoldGuard();
      return true;
}

export function recordFold(engine, sessionId) {
      const g = engine.foldGuard;
      if (!g || g.windowMs <= 0 || g.max <= 0) return;
      const id = String(sessionId ?? '');
      if (!id) return;
      const now = Date.now();
      const hits = (g.hits.get(id) ?? []).filter((ts) => now - ts < g.windowMs);
      hits.push(now);
      g.hits.set(id, hits);
      g.streak.delete(id);
      engine._persistFoldGuard();
}
