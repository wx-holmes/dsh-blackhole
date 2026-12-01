// fold 引擎入口：把各程序组装回一个 BasicCompactionEngine 子类
// 2026-12-02 从 engine.js 拆出（模块矩阵 B3）：方法逻辑在别的程序里，这里只做组装。
import { setupState } from './setup.js';
import { compactIfNeeded, ratioFor } from './if-needed.js';
import { loadFoldGuard, persistFoldGuard, foldBlocked, recordFold } from './guard.js';
import { sampleSurface } from './sample.js';
import { cutRange, nodesOf, spanStats, skipReason } from './range.js';
import { emitEvent } from './emit.js';
import { compactRegion } from './compact-region.js';
import { stats } from './stats.js';

export function makeBlackholeEngine(Base, options = {}) {
  return class BlackholeEngine extends Base {
    constructor(ctx, config = {}) {
      super(ctx, config);
      setupState(this, options);
      this.baseCompact = (agent, trigger, signal) => super.compactIfNeeded(agent, trigger, signal);
      this.baseCompactRegion = (start, end, agent, signal) => super.compactRegion(start, end, agent, signal);
    }

    async compactIfNeeded(agent, trigger, signal) {
      return compactIfNeeded(this, agent, trigger, signal);
    }

    _ratioFor(sessionId) {
      return ratioFor(this, sessionId);
    }

    _loadFoldGuard() {
      return loadFoldGuard(this);
    }

    _persistFoldGuard() {
      return persistFoldGuard(this);
    }

    _foldBlocked(sessionId, opts) {
      return foldBlocked(this, sessionId, opts);
    }

    _recordFold(sessionId) {
      return recordFold(this, sessionId);
    }

    _sampleSurface(session, trigger, measurement, folded, ms) {
      return sampleSurface(this, session, trigger, measurement, folded, ms);
    }

    cutRange(session, start, end, budget) {
      return cutRange(this, session, start, end, budget);
    }

    nodesOf(session) {
      return nodesOf(this, session);
    }

    spanStats(session, start, end) {
      return spanStats(this, session, start, end);
    }

    skipReason(span) {
      return skipReason(this, span);
    }

    emitEvent(event) {
      return emitEvent(this, event);
    }

    async compactRegion(start, end, agent, signal) {
      return compactRegion(this, start, end, agent, signal);
    }

    stats() {
      return stats(this);
    }
  };
}

export { today } from '../region/index.js';
