#!/usr/bin/env node
// blackhole.status.read 的 CLI 入口（2026-11-13 02:2x 按标准 v1.2 加）
// 把心跳文件包成标准 { state: { at, ttlMs, data } }，不再是 raw 文件内容。
// 只读；不改任何东西。
import { readFile } from 'node:fs/promises'

const HEARTBEAT = 'A:\\dsh-home\\blackhole\\state\\heartbeat.json'
const TTL_MS = 120000

try {
  const raw = await readFile(HEARTBEAT, 'utf8')
  const hb = JSON.parse(raw)
  const data = {
    ts: hb.ts ?? null,
    pid: hb.pid ?? null,
    plugin: hb.plugin ?? null,
    tsMs: hb.tsMs ?? null,
  }
  const at = hb.ts ? new Date(hb.ts).toISOString() : new Date().toISOString()
  process.stdout.write(JSON.stringify({ state: { at, ttlMs: TTL_MS, data } }) + '\n')
} catch (error) {
  // 拿不到就写 null 并说明原因，不给上次的值（标准 §一）
  process.stdout.write(JSON.stringify({
    state: {
      at: new Date().toISOString(),
      ttlMs: TTL_MS,
      data: { ts: null, pid: null, plugin: null, tsMs: null },
      error: `心跳文件读不到：${error?.message ?? error}`,
    },
  }) + '\n')
}
