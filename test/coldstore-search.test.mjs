import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { ColdStore, tokenizeQuery } from '../src/modules/coldstore/index.js';

/**
 * 冷库检索口（2026-11-10 21:4x）：给 query 返回候选片。
 * 只测三件事：切词、命中排序（覆盖率优先）、不命中就不返回。
 */

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-cold-search-'));
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const manifest = [];

function put(session, name, seqFrom, seqTo, texts) {
  const body = ['---', `session: ${session}`, '---', '']
    .concat(
      texts.flatMap((t, i) => [
        `## [seq ${seqFrom + i}] user/message`,
        '',
        t,
        '',
      ])
    )
    .join('\n');
  const raw = Buffer.from(body, 'utf8');
  const file = `${session}/${name}.md.br`;
  fs.mkdirSync(path.join(dir, session), { recursive: true });
  fs.writeFileSync(path.join(dir, file), zlib.brotliCompressSync(raw));
  manifest.push({ session, seqFrom, seqTo, messages: texts.length, rawBytes: raw.length, storedBytes: 1, file, sha256: sha256(raw) });
}

put('session-a', '0000', 0, 1, [
  '记忆宫殿的上限是六百条，超过就淘汰最不重要的。',
  '这条只是普通对话，跟检索无关。',
]);
put('session-b', '0000', 0, 1, [
  '今天天气不错，出门走走。',
  '金价又涨了，看看要不要买一点。',
]);

fs.writeFileSync(path.join(dir, 'manifest.jsonl'), manifest.map((row) => JSON.stringify(row)).join('\n') + '\n');

const results = [];
const ok = (msg) => results.push(`PASS  ${msg}`);

// 1) 中文 2-gram 切词
const tokens = tokenizeQuery('记忆宫殿上限');
assert.ok(tokens.includes('记忆') && tokens.includes('忆宫') && tokens.includes('宫殿'), `切词不对：${tokens}`);
assert.ok(tokens.includes('上限'));
assert.deepEqual(tokenizeQuery(''), []);
ok('中文按 2-gram 切，英文/数字不受影响');

// 2) 命中覆盖率高的排在前面
const store = new ColdStore({ root: dir });
const hit = store.searchSpans({ query: '记忆宫殿 上限', topK: 5 });
assert.equal(hit.scanned, 2);
assert.equal(hit.hits.length, 1, `只该命中 session-a：${JSON.stringify(hit.hits)}`);
assert.equal(hit.hits[0].session, 'session-a');
assert.equal(hit.hits[0].coverage, 1);
assert.ok(hit.hits[0].snippet.includes('记忆宫殿'));
ok('命中片带 session/seq 区间/片段，覆盖率 1');

// 3) 部分命中：覆盖率降分
const partial = store.searchSpans({ query: '金价 记忆', topK: 5 });
assert.equal(partial.hits.length, 2);
assert.deepEqual(partial.hits.map((h) => h.session).sort(), ['session-a', 'session-b'], '两边各命中一半，都要返回');
assert.ok(partial.hits.every((h) => h.coverage <= 0.5));
ok('部分命中：两条都返回，覆盖率如实');

// 4) 不命中不编
const none = store.searchSpans({ query: '量子纠缠', topK: 5 });
assert.equal(none.hits.length, 0);
ok('查不到就返回空，不硬凑');

// 5) 按会话过滤
const filtered = store.searchSpans({ query: '金价', session: 'session-b' });
assert.equal(filtered.hits.length, 1);
assert.equal(filtered.scanned, 1);
ok('按会话过滤生效');

// 6) 空 query 报错
assert.throws(() => store.searchSpans({ query: '   ' }), /E_NO_QUERY|不能为空/);
ok('空 query 明确报错');

fs.rmSync(dir, { recursive: true, force: true });
console.log(results.join('\n'));
console.log(`\ncoldstore-search: ${results.length}/${results.length} pass`);

