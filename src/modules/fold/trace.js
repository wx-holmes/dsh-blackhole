// fold/trace：排查日志（DSH 进程里看不到 stdout，只能自己落文件）
import { appendFileSync } from 'node:fs';

const DEFAULT_TRACE_FILE = 'A:\\dsh-plugins\\dsh-blackhole\\trace.log';
const DEFAULT_SAMPLE_FILE = 'A:\\tongwen\\logs\\视界实验\\surface.jsonl';

export function traceFilePath() {
  const custom = process.env?.BLACKHOLE_TRACE;
  return typeof custom === 'string' && custom.length > 0 ? custom : DEFAULT_TRACE_FILE;
}

export function sampleFilePath() {
  const custom = process.env?.BLACKHOLE_SAMPLE;
  return typeof custom === 'string' && custom.length > 0 ? custom : DEFAULT_SAMPLE_FILE;
}

export function trace(line) {
  try {
    appendFileSync(traceFilePath(), `${new Date().toISOString()} ${line}\n`, 'utf8');
  } catch {
    /* 排查日志失败不能影响压缩 */
  }
}
