// 递归抓取 yydocx 分享(zzsp3456)中指定的 5 个更新目录的完整子树。
// 数据源: https://d.yydocx.com  path/list 接口, Authorization: zzsp3456
// 输出: data/yydocx-30-tree.json  { version, source, targets, nodes, stats }
// 支持: --dry(只统计)  --limit=N(测试限流用)  --concurrency=N  断点续抓(读已有 tree.json)
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const OUT = path.join(root, 'data/yydocx-30-tree.json');
const API = 'https://d.yydocx.com/server/front/path/list';
const AUTH = 'zzsp3456';
const PAGE_SIZE = 500;
const DRY = process.argv.includes('--dry');
const argVal = (name, def) => { const m = process.argv.find(a => a.startsWith(`--${name}=`)); return m ? Number(m.split('=')[1]) : def; };
const CONCURRENCY = argVal('concurrency', 3);
const LIMIT = argVal('limit', 0); // 0 = 不限
const REQ_DELAY = 120; // 每次请求后固定延迟 ms（限速，避免限流）

const fileLikeExt = /\.(?:mp4|m4v|mov|avi|mkv|wmv|flv|webm|mp3|m4a|wav|flac|aac|ogg|zip|rar|7z|tar|gz|pdf|doc|docx|xls|xlsx|xlsm|ppt|pptx|txt|md|csv|json|html|htm|jpg|jpeg|png|gif|webp|svg|psd|ai|prproj|aep|exe|apk|dmg|iso|cube|mb|ds_store|ttc|otf|rbz|mmap|tsdownloading|dbf|prj|sbn|sbx|shp|shx|jar|hdr|cpg|fbx|jmx|pst|drawio|rpm|octet-stream|wedrive)(?:$|[?#\s）)】\]》」』”'",，,。；;：:、])/i;
const recName = r => r?.title || r?.displayName || r?.associationFileName || r?.serverFileName || r?.name || '';
const recId = r => String(r?.associationFileId ?? r?.id ?? '');
const recKey = r => `${r?.pathId}:${recId(r)}`;
const isDir = r => Boolean(r && (r.isDir === 1 || r.isDir === true));
function shouldCrawl(r) {
  if (!r) return false;
  const name = recName(r);
  const tail = String(r?.associationFilePath || r?.path || '').split(/[\\/]/).pop();
  if (fileLikeExt.test(`${name} ${tail}`)) return false;
  return isDir(r) || name.includes('【目录】');
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

const TARGETS = [
  { name: '2026-12-09-1', pathId: 22129, fileId: '865232050921855' },
  { name: '2026-12-09-2', pathId: 22130, fileId: '548187673273420' },
  { name: '2026-12-09-3', pathId: 22131, fileId: '725299532078764' },
  { name: '1-6',          pathId: 20789, fileId: '1008833664051569' },
  { name: '9-30',         pathId: 20022, fileId: '449113856858294' },
];

async function postJson(body) {
  let lastErr;
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      const res = await fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: AUTH },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status} ${text.slice(0, 100)}`);
      const json = JSON.parse(text);
      await sleep(REQ_DELAY);
      return json;
    } catch (e) {
      lastErr = e;
      if (attempt < 6) await sleep(400 * attempt * attempt); // 退避 0.4/1.6/3.6/6.4/10s
    }
  }
  throw lastErr;
}

async function fetchAll(rec) {
  const rows = [];
  let page = 1, more = false;
  do {
    const json = await postJson({ pathId: rec.pathId, fileId: String(recId(rec) || 0), page, size: PAGE_SIZE });
    const data = Array.isArray(json.data) ? json.data : Array.isArray(json.result) ? json.result : [];
    rows.push(...data);
    more = Boolean(json.more);
    page++;
    if (page > 100) throw new Error('page overflow: ' + recKey(rec));
  } while (more);
  return rows;
}

// 断点续抓：载入已有 nodes
const nodes = {};
let stats = { fetched: 0, dirs: 0, files: 0, edges: 0, errors: [] };
if (fs.existsSync(OUT)) {
  try {
    const prev = JSON.parse(fs.readFileSync(OUT, 'utf8'));
    Object.assign(nodes, prev.nodes || {});
    if (prev.stats) stats = { ...stats, fetched: prev.stats.fetched || 0, errors: prev.stats.errors || [] };
    console.log('resume from existing tree, nodes=', Object.keys(nodes).length);
  } catch (e) { console.log('ignore broken tree file'); }
}

const queue = [];
const queued = new Set();
for (const t of TARGETS) {
  const key = `${t.pathId}:${t.fileId}`;
  if (!nodes[key]) nodes[key] = { name: t.name, pathId: t.pathId, fileId: t.fileId, isDir: 1, children: [] };
  // 已有 children 的节点跳过重新入队（断点续抓）
  const n = nodes[key];
  if (!n._done) { queue.push({ key, pathId: t.pathId, fileId: t.fileId }); queued.add(key); }
}
// 所有已存在且已 done 的节点：把仍未 done 的子目录入队
for (const [key, n] of Object.entries(nodes)) {
  if (n._done && Array.isArray(n.children)) {
    for (const ck of n.children) {
      const c = nodes[ck];
      if (c && c.isDir && !c._done && !queued.has(ck)) { queued.add(ck); queue.push({ key: ck, pathId: c.pathId, fileId: c.fileId }); }
    }
  }
}

let processed = 0;
async function worker(id) {
  while (queue.length) {
    if (LIMIT && processed >= LIMIT) return;
    const job = queue.shift();
    if (!job) return;
    const node = nodes[job.key];
    if (!node || node._done) continue;
    try {
      const rec = { pathId: job.pathId, associationFileId: job.fileId };
      const rows = await fetchAll(rec);
      stats.fetched++;
      processed++;
      for (const child of rows) {
        const childKey = recKey(child);
        const childNode = {
          name: recName(child), pathId: child.pathId, fileId: recId(child),
          isDir: shouldCrawl(child) ? 1 : 0,
          associationFilePath: child.associationFilePath || '',
          children: [],
        };
        nodes[childKey] = childNode;
        if (!node.children.includes(childKey)) node.children.push(childKey);
        stats.edges++;
        if (childNode.isDir) {
          stats.dirs++;
          if (!nodes[childKey]._done && !queued.has(childKey)) { queued.add(childKey); queue.push({ key: childKey, pathId: child.pathId, fileId: recId(child) }); }
        } else stats.files++;
      }
      node._done = true;
      if (stats.fetched % 25 === 0) console.log(JSON.stringify({ worker: id, ...stats, queue: queue.length, processed }));
    } catch (e) {
      stats.errors.push({ key: job.key, error: String(e.message || e) });
      // 失败的不标记 done，留在文件里下次续抓
      console.error('ERR', job.key, String(e.message || e).slice(0, 120));
    }
  }
}

console.log('start crawl, concurrency=', CONCURRENCY, 'limit=', LIMIT, 'dry=', DRY, 'queue=', queue.length);
await Promise.all(Array.from({ length: CONCURRENCY }, (_, i) => worker(i)));
console.log('DONE', JSON.stringify({ ...stats, queueLeft: queue.length, processed }));

if (!DRY) {
  const payload = { version: '2', source: 'zzsp3456', targets: TARGETS, nodes, stats, generatedAt: new Date().toISOString() };
  fs.writeFileSync(OUT, JSON.stringify(payload));
  console.log('written', OUT, 'nodes=', Object.keys(nodes).length, 'done=', Object.values(nodes).filter(n => n._done).length, 'bytes=', fs.statSync(OUT).size);
}
