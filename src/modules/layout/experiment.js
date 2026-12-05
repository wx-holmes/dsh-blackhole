// layout/experiment：定向实验开关。只数 targets 会话的折叠次数，够数自动关、写样本、叫醒。
// 用法：const exp = createExperiment({config, trace, onWake}); exp.text(t) / exp.onFold(id, info)。
// 不调模型；样本只写本地；wake 由调用方注入（测试可替换）。
import { mkdirSync, appendFileSync } from 'node:fs';
import path from 'node:path';

/**
 * @param {object} options
 * @param {object} [options.config]
 * @param {(msg:string)=>void} [options.onWake] 唤醒回调（由调用方注入）
 * @param {(msg:string)=>void} [options.trace]
 */
export function createExperiment({ config = {}, onWake = null, trace = () => {} } = {}) {
  const targets = new Set((config.targets ?? []).map((s) => String(s)));
  const limit = Math.max(1, Number(config.folds ?? 3));
  const file = config.sampleFile ? String(config.sampleFile) : null;
  const state = {
    armed: config.enabled === true,
    done: false,
    startedAt: Date.now(),
    folds: 0,
    sessionId: null,
    history: [],
  };

  const matches = (sessionId) => targets.size === 0 || targets.has(String(sessionId));

  const persist = (row) => {
    if (!file) return;
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      appendFileSync(file, JSON.stringify(row) + '\n', 'utf8');
    } catch (error) {
      trace(`实验样本写入失败：${error?.message ?? error}`);
    }
  };

  const finish = (reason) => {
    if (state.done) return;
    state.armed = false;
    state.done = true;
    state.endedAt = Date.now();
    const row = {
      type: 'finish',
      reason,
      folds: state.folds,
      sessionId: state.sessionId,
      startedAt: state.startedAt,
      endedAt: state.endedAt,
      history: state.history,
    };
    persist(row);
    trace(`实验结束：${reason}，fold=${state.folds}，样本 ${file ?? '（未配置）'}`);
    if (onWake) {
      try {
        onWake(
          `layout 实验收工：${state.folds} 次折叠（${state.sessionId ?? '?'}）；已自动关闭。` +
            `样本 ${file ?? '（未配置）'}。来收数据、做对比。`
        );
      } catch (error) {
        trace(`实验叫醒失败：${error?.message ?? error}`);
      }
    }
  };

  return {
    get armed() {
      return state.armed && !state.done;
    },
    get state() {
      return { ...state, history: [...state.history] };
    },
    /** 只在实验进行中给文本，否则空串（注册到 systemPrompt.context，关闭=不出现在提示里）。 */
    text(value) {
      return state.armed && !state.done ? String(value ?? '') : '';
    },
    /** 每次真折完调用；只统计目标会话。 */
    onFold(sessionId, info = {}) {
      if (!state.armed || state.done) return { armed: state.armed, folds: state.folds };
      if (!matches(sessionId)) return { armed: true, folds: state.folds };
      state.sessionId = String(sessionId);
      state.folds += 1;
      const row = { type: 'fold', at: Date.now(), sessionId: state.sessionId, index: state.folds, ...info };
      state.history.push(row);
      persist(row);
      if (state.folds >= limit) finish('folds-reached');
      return { armed: state.armed, folds: state.folds };
    },
    /** 手动停：样本里记一条，不叫醒（人已经在看）。 */
    stop(reason = 'manual') {
      if (!state.done) {
        state.armed = false;
        state.done = true;
        state.endedAt = Date.now();
        persist({ type: 'finish', reason, folds: state.folds, sessionId: state.sessionId, startedAt: state.startedAt, endedAt: state.endedAt });
        trace(`实验手动停止：${reason}`);
      }
    },
  };
}
