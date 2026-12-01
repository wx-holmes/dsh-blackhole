// fold/stats：状态查询用的计数
// 2026-12-02 从 engine.js 按方法拆出（模块矩阵 B3），逻辑零改动。

export function stats(engine) {
      return { ...engine.blackhole, pending: engine.archive.list().length };
}
