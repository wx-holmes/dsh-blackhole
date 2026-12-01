import http from 'node:http';
import { CardSearchError, searchCards } from './search.js';

/**
 * 折叠索引的只读 HTTP 口（给枢纽用：只读能力只认 file / http）。
 *
 * 端口：GET /cards/search?query=...&limit=8&includeNoise=0
 *       GET /health
 *
 * 只绑 127.0.0.1；出错一律 JSON {ok:false,code,message}，不炸插件。
 */
export function createSearchServer({ archiveRoot, logger = null } = {}) {
  return http.createServer((req, res) => {
    const send = (status, payload) => {
      const body = JSON.stringify(payload);
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(body);
    };
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method !== 'GET') {
        send(405, { ok: false, code: 'E_METHOD', message: '只支持 GET' });
        return;
      }
      if (url.pathname === '/health') {
        send(200, { ok: true, plugin: 'dsh-blackhole', service: 'cards-search' });
        return;
      }
      if (url.pathname === '/cards/search') {
        const query = url.searchParams.get('query') ?? '';
        const limit = Number(url.searchParams.get('limit') ?? 8);
        const includeNoise = ['1', 'true', 'yes'].includes(String(url.searchParams.get('includeNoise') ?? '').toLowerCase());
        const result = searchCards({ archiveRoot, query, limit, includeNoise });
        send(200, result);
        return;
      }
      send(404, { ok: false, code: 'E_NOT_FOUND', message: `没有这个口：${url.pathname}` });
    } catch (error) {
      const code = error instanceof CardSearchError ? error.code : 'E_INTERNAL';
      send(code === 'E_EMPTY_QUERY' ? 400 : 500, { ok: false, code, message: String(error?.message ?? error) });
    }
  });
}

export function startHttpSearch({ archiveRoot, host = '127.0.0.1', port = 18788, logger = null } = {}) {
  const server = createSearchServer({ archiveRoot, logger });
  const state = { server, url: null, error: null };
  server.on('error', (error) => {
    state.error = error;
    logger?.warn?.(`blackhole: 检索口启动失败（不影响压缩）：${error?.message ?? error}`);
  });
  server.listen(port, host, () => {
    const addr = server.address();
    state.url = `http://${host}:${addr.port}`;
    logger?.info?.(`blackhole: 检索口 ${state.url}/cards/search`);
  });
  server.unref?.();
  return {
    server,
    get url() {
      return state.url;
    },
    get error() {
      return state.error;
    },
    close() {
      try {
        server.close();
      } catch {
        // 关不掉也不影响卸载流程
      }
    },
  };
}
