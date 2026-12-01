import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
const rows = fs.readFileSync('A:\\tongwen\\handoff\\研究\\召回评测-样本-v1\\samples-v1.jsonl','utf8').trim().split('\n').map(l=>JSON.parse(l));
for (const r of rows) {
  const out = execFileSync('A:\\ai\\node.exe',['A:\\dsh-plugins\\dsh-blackhole\\bin\\retrieve-idx.mjs','--query',r.query,'--topK','20'],{encoding:'utf8'});
  const j = JSON.parse(out.trim().split('\n').pop());
  console.log(`${String(j.latencyMs).padStart(4)}ms path=${j.path} scanned=${j.scanned} tokens=${j.tokens.length} | ${r.id} ${r.query.slice(0,28)}`);
}
