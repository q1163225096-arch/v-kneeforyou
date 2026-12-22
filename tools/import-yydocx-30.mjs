// 把 tools/crawl-yydocx-30.mjs 抓到的 5 个 yydocx 更新目录导入站点。
// - 首页 root 新建顶层「30」（与「自用」「50」并列）
// - 5 个更新目录及其完整子树写入浏览层 children/cNNNN.json + childFiles + child-index
// - 同步 bootstrap-data.js
// - 增量追加 fast-search r 行块 + posting + directories.bin + manifest
//
// 用法：
//   node tools/import-yydocx-30.mjs            # dry-run
//   node tools/import-yydocx-30.mjs --apply    # 实际写入
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APPLY = process.argv.includes('--apply');
const NEW_VERSION = '20261216-yydocx-30-1';
const TREE_FILE = path.join(root, 'data/yydocx-30-tree.json');
const SITE_JSON = path.join(root, 'data/site-data.json');
const BOOT_JS = path.join(root, 'data/bootstrap-data.js');
const CHILD_DIR = path.join(root, 'data/children');
const CHILD_INDEX_DIR = path.join(root, 'data/child-index');
const FS_DIR = path.join(root, 'data/fast-search');

// ---------- 与 script.js / search-worker.js / rebuild-postings.mjs 同一套索引规则 ----------
const source = fs.readFileSync(path.join(root, 'script.js'), 'utf8');
const replacements = vm.runInNewContext(source.match(/const replacementParts = (\[[\s\S]*?\n  \]);/)[1]);
const pattern = new RegExp(replacements.map(p => p.join('')).join('|'), 'gi');
const PLATFORM_TAGS = ['小鹅','目录','B站','CCtalk','学浪','小额','海豚','易知','人人讲','ClassIn','创客','荔枝','短书','海豚知道','伯索云','千聊','钉钉','问到','头条','易知课堂','优课','有赞'];
const BRACKET_TAG_RE = new RegExp('[【\\[]\\s*(?:' + PLATFORM_TAGS.slice().sort((a,b)=>b.length-a.length).map(t=>t.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|') + ')\\s*[】\\]]','gi');
const NOISE_WORD_RE = /课件|资料/g;
const BRACE_NUM_RE = /\{\s*[0-9]+\s*\}/g;
const HASH_NUM_RE = /#[0-9]+#/g;
const BRACKET_NUM_RE = /\[\s*[0-9]+\s*\]/g;
const EMPTY_BRACKET_RE = /[【\[][】\]]/g;
const LEADING_NUM_RE = /^\s*[0-9]+\s*[-_.、,，:：)\]']\s*/;
const PAREN_DIGIT_LETTER_RE = /[（(]([0-9A-Za-z]{4})[）)]/g;
const RES_RE = /\b\d{3,4}[Pp]\b|\b[24][Kk]\b/g;
function stripIndexNoise(s) {
  let text = String(s == null ? '' : s)
    .replace(PAREN_DIGIT_LETTER_RE, (m, g) => (/[0-9]/.test(g) && /[A-Za-z]/.test(g) ? '' : m))
    .replace(RES_RE, '')
    .replace(BRACKET_TAG_RE, '')
    .replace(NOISE_WORD_RE, '')
    .replace(BRACE_NUM_RE, '')
    .replace(HASH_NUM_RE, '')
    .replace(BRACKET_NUM_RE, '')
    .replace(EMPTY_BRACKET_RE, '');
  for (let i = 0; i < 5; i++) { const next = text.replace(LEADING_NUM_RE, ''); if (next === text) break; text = next; }
  return text;
}
const EXT = new Set(['mp4','mkv','avi','mov','wmv','flv','m4v','mpg','mpeg','webm','3gp','ts','m2ts','vob','rm','rmvb','mp3','wav','flac','aac','ogg','oga','m4a','wma','ape','opus','pdf','doc','docx','xls','xlsx','ppt','pptx','txt','rtf','md','csv','epub','mobi','azw','wps','et','dps','pps','pot','key','numbers','pages','log','ini','cfg','yaml','yml','toml','lock','jpg','jpeg','png','gif','bmp','tif','tiff','webp','svg','ico','heic','heif','zip','rar','7z','tar','gz','bz2','xz','iso','dmg','tgz','z','lz','js','ts','json','xml','html','htm','css','py','java','c','cpp','h','hpp','sh','bat','ps1','exe','dll','so','dylib','apk','ipa','bin','dat','db','sqlite','sql','ttf','otf','woff','woff2','eot','psd','ai','eps','indd','cdr','dwg','dxf','blend','obj','fbx','stl','skp','swf','fla','as','swc','ics','vcf','torrent','img']);
function stripExt(raw) {
  let base = String(raw == null ? '' : raw);
  let m;
  while ((m = base.match(/\.([a-z0-9]{1,12})$/i)) && EXT.has(m[1].toLowerCase())) base = base.slice(0, m.index);
  return base;
}
const normalize = s => String(s || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const EXCLUDE = new Set(['课程', '资料']);
function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; }
function encode(list) {
  const bytes = []; let previous = 0;
  for (const id of list) { let n = id - previous; previous = id; while (n >= 128) { bytes.push((n & 127) | 128); n = Math.floor(n / 128); } bytes.push(n); }
  return Buffer.from(bytes).toString('base64');
}
function decode(entry) {
  const bytes = Buffer.from(entry[1], 'base64');
  const result = new Uint32Array(entry[0]);
  let value = 0, shift = 0, previous = 0, index = 0;
  for (const byte of bytes) {
    value |= (byte & 127) << shift;
    if (byte & 128) shift += 7;
    else { previous += value; result[index++] = previous >>> 0; value = 0; shift = 0; }
  }
  return result;
}

// ---------- 1. 读取抓取树 ----------
if (!fs.existsSync(TREE_FILE)) throw new Error('缺少 ' + TREE_FILE + '，请先运行 tools/crawl-yydocx-30.mjs');
const tree = JSON.parse(fs.readFileSync(TREE_FILE, 'utf8'));
const nodes = tree.nodes || {};
const targets = tree.targets || [];
if (targets.length !== 5) throw new Error('targets 数量不是 5');
const undone = Object.entries(nodes).filter(([k, n]) => n.isDir && !n._done).length;
if (undone) throw new Error(`还有 ${undone} 个目录未抓完，请续抓后再导入`);
console.log(`抓取树: ${Object.keys(nodes).length} 节点, ${tree.stats?.edges || 0} 边, errors=${tree.stats?.errors?.length || 0}`);

// ---------- 2. 构建「30」浏览层 ----------
const site = JSON.parse(fs.readFileSync(SITE_JSON, 'utf8'));
site.children ||= {};
site.childFiles ||= {};
site.root ||= [];

const ROOT30 = {
  shortId: 545, diskId: 30, title: '30', associationType: 1,
  associationFilePath: '/30', associationFileId: '30',
  pathId: 'local-30', category: 6, isDir: 1,
};
const KEY30 = 'local-30:30';
const root30Exists = site.root.some(r => r.pathId === 'local-30' && String(r.associationFileId) === '30');
console.log(`root 中「30」: ${root30Exists ? '已存在' : '将新建'}`);

// 父 -> 子 compact 行
function compactChild(node) {
  return [node.name || '', String(node.fileId || ''), node.isDir ? 1 : 0, 6, 0, String(node.pathId || '')];
}
const childrenByKey = new Map(); // key -> compact rows
const pathOfKey = new Map();     // key -> /30/... 路径
const nodeByKey = new Map();     // key -> node

for (const t of targets) {
  const key = `${t.pathId}:${t.fileId}`;
  const n = nodes[key];
  if (!n) throw new Error(`target 节点缺失: ${key}`);
  pathOfKey.set(key, `/30/${t.name}`);
  nodeByKey.set(key, n);
}

// 深度优先展开父子关系，生成每个目录的 children 行和每个节点路径
function walk(key, visited) {
  const n = nodeByKey.get(key);
  if (!n) return;
  if (visited.has(key)) return;
  visited.add(key);
  const parentPath = pathOfKey.get(key);
  const rows = [];
  for (const ck of n.children || []) {
    const c = nodes[ck];
    if (!c) continue;
    rows.push(compactChild(c));
    nodeByKey.set(ck, c);
    if (!pathOfKey.has(ck)) pathOfKey.set(ck, `${parentPath}/${c.name || ''}`);
  }
  childrenByKey.set(key, rows);
  for (const ck of n.children || []) if (nodes[ck] && nodes[ck].isDir) walk(ck, visited);
}
for (const t of targets) walk(`${t.pathId}:${t.fileId}`, new Set());

// 「30」自己的 children = 5 个 target
const key30Rows = targets.map(t => {
  const n = nodes[`${t.pathId}:${t.fileId}`];
  return [t.name, String(t.fileId), 1, 6, 0, String(t.pathId)];
});
childrenByKey.set(KEY30, key30Rows);
pathOfKey.set(KEY30, '/30');

console.log(`目录节点: ${childrenByKey.size} 个（含「30」），待写 children 文件 ${childrenByKey.size} 个`);

// 分配 children 文件号：已有 key 复用，其余从最大号 +1
let maxChildNo = 0;
for (const f of Object.values(site.childFiles)) {
  const m = String(f).match(/c(\d+)\.json$/);
  if (m) maxChildNo = Math.max(maxChildNo, Number(m[1]));
}
const newChildFiles = []; // { key, file }
const reusedChildFiles = [];
for (const key of childrenByKey.keys()) {
  const existing = site.childFiles[key];
  if (existing) { reusedChildFiles.push({ key, file: existing }); continue; }
  const file = `children/c${String(++maxChildNo).padStart(4, '0')}.json`;
  newChildFiles.push({ key, file });
  site.childFiles[key] = file;
}
console.log(`children 文件: 新建 ${newChildFiles.length}，复用 ${reusedChildFiles.length}`);

// ---------- 3. 构建 fast-search r 行 ----------
const manifest = JSON.parse(fs.readFileSync(path.join(FS_DIR, 'manifest.json'), 'utf8'));
const baseTotal = manifest.total;
const newIndexRows = [];
const indexedKeys = new Set();

// 不索引「30」root 自身（与「50」一致，50 的 r 行从其子项开始）
for (const [key, nodePath] of pathOfKey) {
  if (key === KEY30) continue;
  const n = nodeByKey.get(key);
  if (!n) continue;
  if (indexedKeys.has(key)) continue;
  indexedKeys.add(key);
  const name = n.name || '';
  const isDir = n.isDir ? 1 : 0;
  // remote r 行: [1, name, path, null, pathId, pathId, isDir, 6, 0]
  newIndexRows.push([1, name, nodePath, null, n.pathId, n.pathId, isDir, 6, 0]);
}
console.log(`r 行: ${newIndexRows.length} 行（目录 ${newIndexRows.filter(r => r[6]).length} + 文件 ${newIndexRows.filter(r => !r[6]).length}）`);

const postings = new Map();
let newDirCount = 0, newFileCount = 0, excludedRows = 0;
newIndexRows.forEach((row, i) => {
  const docId = baseTotal + i;
  const isDir = row[6] === 1;
  // 与 rebuild-postings.mjs 的 remote 分支一致：先替换显示词，再 stripExt / stripNoise
  const base = String(row[1] || '').replace(pattern, 'kneeforyou');
  const name = normalize(stripIndexNoise(stripExt(base)));
  if (EXCLUDE.has(name) || !name) { excludedRows++; return; }
  if (isDir) newDirCount++; else newFileCount++;
  const chars = Array.from(name);
  const tokens = new Set();
  for (let j = 0; j + 1 < chars.length; j++) tokens.add('b' + chars[j] + chars[j + 1]);
  for (const token of tokens) {
    let list = postings.get(token);
    if (!list) postings.set(token, (list = []));
    list.push(docId);
  }
});
console.log(`posting: ${postings.size} token, 进索引 ${newDirCount} 目录 + ${newFileCount} 文件, 剔空 ${excludedRows}`);

// 哈希自检
for (const token of ['b30', 'b目录']) {
  const f = path.join(FS_DIR, `p${String(hash(token) % manifest.shardCount).padStart(4, '0')}.json.gz`);
  if (!fs.existsSync(f)) throw new Error(`哈希自检失败: ${token} -> ${f}`);
}
const shardIds = new Set([...postings.keys()].map(t => hash(t) % manifest.shardCount));
if (shardIds.size < 100) throw new Error(`分片分布异常: ${postings.size} token 只落 ${shardIds.size} 分片`);
console.log(`哈希自检通过: 落在 ${shardIds.size} 个分片`);

if (!APPLY) {
  console.log('\n--- DRY-RUN 结束，加 --apply 实际写入 ---');
  process.exit(0);
}

console.log('\n开始写入...');

// A. children 文件
fs.mkdirSync(CHILD_DIR, { recursive: true });
for (const { key, file } of [...newChildFiles, ...reusedChildFiles]) {
  fs.writeFileSync(path.join(root, 'data', file), JSON.stringify({
    format: 'yyc1', data: childrenByKey.get(key), more: false, page: 1, pageSize: 500,
  }));
}
console.log(`A. children: 写入 ${childrenByKey.size} 个文件`);

// B. root + site-data.json
if (!root30Exists) site.root.push(ROOT30);
site.generatedAt = new Date().toISOString();
fs.writeFileSync(SITE_JSON, JSON.stringify(site));
console.log(`B. site-data.json: root ${site.root.length} 项, childFiles ${Object.keys(site.childFiles).length} 项`);

// C. bootstrap-data.js（生产前端读这个）
{
  const bootText = fs.readFileSync(BOOT_JS, 'utf8');
  const bm = bootText.match(/^(window\.YYDOCX_DATA = )(\{.*?\})(;?\s*)$/s);
  if (!bm) throw new Error('bootstrap-data.js 格式不符合预期');
  const bd = JSON.parse(bm[2]);
  bd.info = site.info;
  bd.root = site.root;
  bd.children = site.children;
  bd.generatedAt = site.generatedAt;
  bd.childFiles = {};
  fs.writeFileSync(BOOT_JS, bm[1] + JSON.stringify(bd) + (bm[3] || ';\n'));
  console.log('C. bootstrap-data.js: root/children/info 已同步');
}

// D. child-index
const touchedIndex = new Map();
for (const { key, file } of [...newChildFiles, ...reusedChildFiles]) {
  const idx = 'i' + String(hash(key) % 256).padStart(3, '0');
  if (!touchedIndex.has(idx)) {
    const p = path.join(CHILD_INDEX_DIR, idx + '.json');
    touchedIndex.set(idx, fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : {});
  }
  touchedIndex.get(idx)[key] = file;
}
for (const [idx, json] of touchedIndex) fs.writeFileSync(path.join(CHILD_INDEX_DIR, idx + '.json'), JSON.stringify(json));
console.log(`D. child-index: 写入 ${touchedIndex.size} 个 i 文件, +${newChildFiles.length + reusedChildFiles.length} 映射`);

// E. r 行块追加
const blockFiles = fs.readdirSync(FS_DIR).filter(f => /^r\d{5}\.json\.gz$/.test(f)).sort();
const rowSize = manifest.rowSize;
const oldBlockCount = blockFiles.length;
let lastBlockIndex = oldBlockCount, lastBlock = [];
const lastFile = blockFiles[blockFiles.length - 1];
if (lastFile) {
  const arr = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(FS_DIR, lastFile))).toString());
  if (arr.length < rowSize) { lastBlock = arr; lastBlockIndex = Number(lastFile.slice(1, 6)); }
}
let written = 0;
const flushBlock = () => {
  fs.writeFileSync(path.join(FS_DIR, `r${String(lastBlockIndex).padStart(5, '0')}.json.gz`), zlib.gzipSync(JSON.stringify(lastBlock), { level: 9 }));
  lastBlock = []; lastBlockIndex++;
};
while (written < newIndexRows.length) {
  const take = newIndexRows.slice(written, written + (rowSize - lastBlock.length));
  lastBlock.push(...take); written += take.length;
  if (lastBlock.length >= rowSize) flushBlock();
}
if (lastBlock.length) flushBlock();
console.log(`E. r 行块: 追加 ${newIndexRows.length} 行, 块数 ${oldBlockCount} -> ${lastBlockIndex}`);

// F. posting 增量
const byShard = new Map();
for (const [token, list] of postings) {
  const s = hash(token) % manifest.shardCount;
  if (!byShard.has(s)) byShard.set(s, new Map());
  byShard.get(s).set(token, list);
}
let newTokens = 0;
for (const [s, tokenMap] of byShard) {
  const file = path.join(FS_DIR, `p${String(s).padStart(4, '0')}.json.gz`);
  const shard = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString());
  for (const [token, list] of tokenMap) {
    if (Object.prototype.hasOwnProperty.call(shard, token)) {
      const existing = decode(shard[token]);
      const merged = new Uint32Array(existing.length + list.length);
      merged.set(existing, 0); merged.set(list, existing.length);
      shard[token] = [merged.length, encode(Array.from(merged))];
    } else { shard[token] = [list.length, encode(list)]; newTokens++; }
  }
  fs.writeFileSync(file, zlib.gzipSync(JSON.stringify(shard), { level: 9 }));
}
console.log(`F. posting: 写入 ${byShard.size} 分片, 新 token ${newTokens}`);

// G. directories.bin
const dirFile = path.join(FS_DIR, 'directories.bin');
const oldBits = fs.readFileSync(dirFile);
const newTotal = baseTotal + newIndexRows.length;
const newBits = Buffer.alloc(Math.ceil(newTotal / 8));
oldBits.copy(newBits);
newIndexRows.forEach((row, i) => {
  if (row[6] !== 1) return;
  const base = String(row[1] || '').replace(pattern, 'kneeforyou');
  const name = normalize(stripIndexNoise(stripExt(base)));
  if (EXCLUDE.has(name) || !name) return;
  const docId = baseTotal + i;
  newBits[docId >>> 3] |= 1 << (docId & 7);
});
fs.writeFileSync(dirFile, newBits);
console.log(`G. directories.bin: ${oldBits.length} -> ${newBits.length} bytes`);

// H. manifest
const newManifest = {
  format: manifest.format, version: NEW_VERSION, total: newTotal,
  folders: manifest.folders + newDirCount, files: manifest.files + newFileCount,
  rowSize, rowChunks: lastBlockIndex, shardCount: manifest.shardCount,
  tokens: manifest.tokens + newTokens,
};
fs.writeFileSync(path.join(FS_DIR, 'manifest.json'), JSON.stringify(newManifest));
const topMeta = JSON.parse(fs.readFileSync(path.join(root, 'data/search-manifest.json'), 'utf8'));
topMeta.version = NEW_VERSION; topMeta.updatedAt = new Date().toISOString();
topMeta.total = newTotal; topMeta.folders = newManifest.folders; topMeta.files = newManifest.files;
fs.writeFileSync(path.join(root, 'data/search-manifest.json'), JSON.stringify(topMeta));
console.log(`H. manifest: total ${manifest.total} -> ${newTotal}, folders ${manifest.folders} -> ${newManifest.folders}, tokens ${manifest.tokens} -> ${newManifest.tokens}`);

// I. 版本号（按磁盘实际值）
function bumpInFile(file, pairs) {
  let s = fs.readFileSync(file, 'utf8');
  for (const [from, to] of pairs) {
    if (!s.includes(from)) throw new Error(`${file} 里找不到 ${from}`);
    s = s.split(from).join(to);
  }
  fs.writeFileSync(file, s);
}
const OLD = '20261208-remove-dup-canvas-1';
bumpInFile(path.join(root, 'script.js'), [
  [`const CLIENT_VERSION = "${OLD}";`, `const CLIENT_VERSION = "${NEW_VERSION}";`],
  [`const FAST_SEARCH_INDEX_VERSION = "${OLD}";`, `const FAST_SEARCH_INDEX_VERSION = "${NEW_VERSION}";`],
  [`const CHILD_INDEX_VERSION = "${OLD}";`, `const CHILD_INDEX_VERSION = "${NEW_VERSION}";`],
]);
bumpInFile(path.join(root, 'index.html'), [
  [`./data/bootstrap-data.js?v=${OLD}`, `./data/bootstrap-data.js?v=${NEW_VERSION}`],
  [`./script.js?v=${OLD}`, `./script.js?v=${NEW_VERSION}`],
]);
bumpInFile(path.join(root, 'tools/rebuild-postings.mjs'), [
  [`const NEW_VERSION = '${OLD}';`, `const NEW_VERSION = '${NEW_VERSION}';`],
]);
console.log('I. 版本号全部升到', NEW_VERSION);

console.log('\n完成。');
