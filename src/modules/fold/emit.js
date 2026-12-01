// fold/emit：往 <stateRoot>/events.jsonl 写器官事件
// 2026-12-02 从 engine.js 按方法拆出（模块矩阵 B3），逻辑零改动。
import { appendEvent } from '../events/index.js';
import { trace } from './trace.js';

export function emitEvent(engine, event) {
      if (!engine.events?.enabled) return null;
      // owner 统一在这里补：三个发射点不必各自记着（漏一个就少一份归属）
      const enriched = {
        ...event,
        payload: { ...(event?.payload ?? {}), owner: engine.events.owner },
      };
      const written = appendEvent(engine.events.stateRoot, enriched);
      if (!written) trace(`events: 写入失败（不影响压缩）type=${event?.type ?? '?'}`);
      else trace(`events: ${written.type} ${written.subject}`);
      return written;
}
