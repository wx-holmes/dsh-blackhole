// blocks/store：原文块仓库（压缩 / 取回 / 搜索都走它）
import fs from 'node:fs';
import path from 'node:path';
import {
  BLOCK_ID_PREFIX,
  DEFAULT_READ_LIMIT,
  DEFAULT_SUMMARY_CHARS,
  ID_RE,
  dayStamp,
  extractiveSummary,
  firstLine,
  sha256,
  snippetOf,
  splitTags,
  tokenize,
} from './text.js';

export class BlockStoreError extends Error {
  constructor(code, message, detail = null) {
    super(message);
    this.name = 'BlockStoreError';
    this.code = code;
    this.detail = detail;
  }
}

export class BlockStore {
  constructor({ stateRoot, blocksRoot, now = () => new Date() } = {}) {
    const root = blocksRoot || (stateRoot ? path.join(stateRoot, 'blocks') : '');
    if (!root) throw new BlockStoreError('E_NO_ROOT', 'BlockStore 需要 stateRoot 或 blocksRoot');
    this.root = root;
    this.now = now;
  }

  get indexPath() {
    return path.join(this.root, 'index.jsonl');
  }

  ensure() {
    fs.mkdirSync(this.root, { recursive: true });
  }

  fileFor(id) {
    if (!ID_RE.test(String(id ?? ''))) {
      throw new BlockStoreError('E_BAD_ID', `不是合法的块 id：${id}`);
    }
    return path.join(this.root, `${id}.md`);
  }

  metaFor(id) {
    return path.join(this.root, `${id}.json`);
  }

  /**
   * 写入一块原文并返回摘要句柄。
   * @returns {{id:string,path:string,summary:string,bytes:number,chars:number,deduped:boolean,createdAt:string}}
   */
  put({ content, title = '', summary = '', source = '', tags = [], maxSummaryChars = DEFAULT_SUMMARY_CHARS } = {}) {
    const text = String(content ?? '');
    if (!text.trim()) throw new BlockStoreError('E_EMPTY', 'content 为空，没什么可压的');
    this.ensure();

    const hash = sha256(text);
    const created = this.now();
    const id = `${BLOCK_ID_PREFIX}_${dayStamp(created)}_${hash.slice(0, 8)}`;
    const file = this.fileFor(id);

    if (fs.existsSync(file) && fs.existsSync(this.metaFor(id))) {
      const meta = this.readMeta(id);
      return { ...meta, deduped: true };
    }

    const effectiveSummary = String(summary ?? '').trim() || extractiveSummary(text, maxSummaryChars);
    const meta = {
      id,
      title: String(title ?? '').trim() || firstLine(text),
      summary: effectiveSummary,
      bytes: Buffer.byteLength(text, 'utf8'),
      chars: text.length,
      hash,
      source: String(source ?? '').trim(),
      tags: splitTags(tags),
      createdAt: created.toISOString(),
      path: file,
    };

    fs.writeFileSync(file, text, 'utf8');
    fs.writeFileSync(this.metaFor(id), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
    fs.appendFileSync(this.indexPath, `${JSON.stringify(meta)}\n`, 'utf8');
    return { ...meta, deduped: false };
  }

  readMeta(id) {
    this.fileFor(id); // 先校验 id：非法 id 不许拼出仓外的路径
    const file = this.metaFor(id);
    if (!fs.existsSync(file)) {
      throw new BlockStoreError('E_NOT_FOUND', `没有这个块：${id}`, { id });
    }
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      throw new BlockStoreError('E_BAD_META', `块的元数据损坏：${id}`, { id, cause: String(error?.message ?? error) });
    }
  }

  /** 取回原文，可分段读（offset/limit 按字符）。 */
  read(id, { offset = 0, limit = DEFAULT_READ_LIMIT } = {}) {
    this.readMeta(id);
    const file = this.fileFor(id);
    const text = fs.readFileSync(file, 'utf8');
    const start = Math.max(0, Number(offset) || 0);
    const size = Math.max(1, Number(limit) || DEFAULT_READ_LIMIT);
    return {
      id,
      text: text.slice(start, start + size),
      offset: start,
      limit: size,
      chars: text.length,
      truncated: start + size < text.length,
    };
  }

  /** 读索引（坏行跳过并计数）。 */
  readIndex() {
    if (!fs.existsSync(this.indexPath)) return { rows: [], broken: 0 };
    const rows = [];
    let broken = 0;
    for (const line of fs.readFileSync(this.indexPath, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        rows.push(JSON.parse(line));
      } catch {
        broken += 1;
      }
    }
    return { rows, broken };
  }

  /**
   * 关键词搜索：标题 3 分、摘要 2 分、标签 1 分；`full` 时再扫原文。
   * 不依赖任何外部索引服务，块少的时候比建全文索引更稳。
   */
  search(query, { limit = 8, full = false, source = '' } = {}) {
    const tokens = tokenize(query);
    if (!tokens.length) throw new BlockStoreError('E_EMPTY_QUERY', 'query 为空');
    const { rows } = this.readIndex();
    const hits = [];
    for (const row of rows) {
      if (source && row.source !== source) continue;
      const title = String(row.title ?? '');
      const summary = String(row.summary ?? '');
      const tags = Array.isArray(row.tags) ? row.tags.join(' ') : '';
      let score = 0;
      for (const token of tokens) {
        if (title.includes(token)) score += 3;
        if (summary.includes(token)) score += 2;
        if (tags.includes(token)) score += 1;
      }
      let bodyHit = false;
      if (full && score === 0) {
        try {
          const text = fs.readFileSync(this.fileFor(row.id), 'utf8');
          bodyHit = tokens.some((token) => text.includes(token));
          if (bodyHit) score = 1;
        } catch {
          /* 原文丢了不影响其余结果 */
        }
      }
      if (score > 0) hits.push({ ...row, score, snippet: snippetOf(summary, tokens), bodyHit });
    }
    hits.sort((a, b) => b.score - a.score || String(b.createdAt).localeCompare(String(a.createdAt)));
    return hits.slice(0, Math.max(1, Number(limit) || 8));
  }

  status() {
    const { rows, broken } = this.readIndex();
    let bytes = 0;
    let missing = 0;
    for (const row of rows) {
      try {
        bytes += fs.statSync(this.fileFor(row.id)).size;
      } catch {
        missing += 1;
      }
    }
    const recent = [...rows].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 5);
    return { root: this.root, blocks: rows.length, bytes, missing, brokenIndexLines: broken, recent };
  }
}
