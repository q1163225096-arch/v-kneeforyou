// 删除 20261224 小鹅通批次在 /自用/其它 下新建的 42 门重复课程
// （5 门 0 文件空壳 + 37 门跨分类同名副本），保留网站原有带【小鹅】前缀的老课程。
//
// 机制（与 cleanup-classin-one.mjs 一致，并补齐浏览层/版本号/重建语义）：
//   1. 扫 r 行块定位 docId（路径命中任一 TARGET 前缀）
//   2. 从各父 entry 移除指向 scrub 的行，删除 scrub 目录自身的桶 entry
//   3. p 倒排删 docId（varint delta 解码/过滤/重编码），统计被删空的 token
//   4. directories.bin 清目录位
//   5. child-index / site-data.childFiles 去键，bootstrap 同步
//   6. manifest / search-manifest 统计与版本、五处版本号、rebuild 删除语义登记
//   r 行块留占位（docId 对齐不变，与「空名行只占 docId」同惯例）。
//
// 用法: node tools/cleanup-xiaoe-dups.mjs [--apply]
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const APPLY = process.argv.includes('--apply');
const FS_DIR = path.join(root, 'data/fast-search');
const BUCKET_DIR = path.join(root, 'data/self-use/children');
const CHILD_INDEX_DIR = path.join(root, 'data/child-index');
const NEW_VERSION = '20261224-xiaoe-dedup-1';
const OLD_VERSION = '20261224-xiaoe-inc-1';
const NAMES = [
 "中医的价值观与方法论",
 "智慧生活，当归健康（第一季）--饮食生活起居（网络班）",
 "有声书 《精神健康讲记》",
 "应季顺养之春季篇",
 "王超丨智慧生活，当归健康",
 "孙鹏飞丨解密圆运动（赠送补遗课程）",
 "尚旭丨解密中医源代码",
 "上平素描基础系统班",
 "潘毅 周易与中医",
 "萌系少女插画入门基础课（黑猫拿拿）",
 "六科联报特惠（中综强化飞跃系列课）",
 "六科联报特惠（中综基础精讲系列课程）",
 "零起点学中医 三期",
 "李中正丨走进《黄帝内经》•灵枢篇",
 "李杭洲、夏洁楠丨零起点学中医育儿",
 "古代中医基础入门先导课",
 "愤怒的调音师 音响中级课程",
 "电工视频课程",
 "车尔尼练习曲849",
 "sps在脊柱侧弯中的运用",
 "PLC变频器通讯视频课程",
 "IPAD插画-10期作业课",
 "2026年中西医医师资格【高端取证班】",
 "0714期正式课2025",
 "30天【男颜之瘾】男头团练课-塔集社",
 "54期 3D游戏建模次世代基础班",
 "26年中西医【考点精讲班Ⅰ】中医基础",
 "26年中西医【考点精讲班Ⅱ】中西医临床",
 "26年中西医【技能特训营Ⅱ】第二站中医操作",
 "26年中西医【技能专项直播】",
 "26年中西医【技能特训营Ⅲ】第三站西医操作",
 "26年中西医【技能特训营Ⅰ】第一站病例分析",
 "20期 3D游戏建模次世代角色班",
 "19期 3D游戏建模次世代角色班",
 "【真题串讲】近13年中综真题讲解（2010-2022）",
 "【月卡】健衡康复圈月度会员2.0",
 "【塔集社】茶话会",
 "【合辑】中医考研学霸上岸经验分享（80多位学长学姐语音分享）",
 "《零起点学中医》三期大专栏",
 "《楚颂》三导师大曲特训营",
 "高尔机学院Solidworks实战教学（第八期）",
 "Materials Studio专题培训：锂电池液态_固态电解质计算"
];
const TARGETS = NAMES.map(n => '/自用/其它/' + n);

// —— 与 merge/worker 同一套管线（仅用于 posting scrub 的 token 计算）——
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
    .replace(PAREN_DIGIT_LETTER_RE, (m, g) => (/[0-9]/.test(g) && /[A-Za-z]/.test(g) ? '' : m)).replace(RES_RE, '')
    .replace(BRACKET_TAG_RE, '').replace(NOISE_WORD_RE, '').replace(BRACE_NUM_RE, '')
    .replace(HASH_NUM_RE, '').replace(BRACKET_NUM_RE, '').replace(EMPTY_BRACKET_RE, '');
  for (let i = 0; i < 5; i++) { const next = text.replace(LEADING_NUM_RE, ''); if (next === text) break; text = next; }
  return text;
}
const normalize = s => String(s || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const EXT = new Set(['mp4','mkv','avi','mov','wmv','flv','m4v','mpg','mpeg','webm','3gp','ts','m2ts','vob','rm','rmvb','mp3','wav','flac','aac','ogg','oga','m4a','wma','ape','opus','pdf','doc','docx','xls','xlsx','ppt','pptx','txt','rtf','md','csv','epub','mobi','azw','wps','et','dps','pps','pot','key','numbers','pages','log','ini','cfg','yaml','yml','toml','lock','jpg','jpeg','png','gif','bmp','tif','tiff','webp','svg','ico','heic','heif','zip','rar','7z','tar','gz','bz2','xz','iso','dmg','tgz','z','lz','js','ts','json','xml','html','htm','css','py','java','c','cpp','h','hpp','sh','bat','ps1','exe','dll','so','dylib','apk','ipa','bin','dat','db','sqlite','sql','ttf','otf','woff','woff2','eot','psd','ai','eps','indd','cdr','dwg','dxf','blend','obj','fbx','stl','skp','swf','fla','swc','ics','vcf','torrent','img']);
function stripExt(raw){let b=String(raw==null?'':raw);let m;while((m=b.match(/\.([a-z0-9]{1,12})$/i))&&EXT.has(m[1].toLowerCase()))b=b.slice(0,m.index);return b;}
function tokensOf(name, isDir) {
  const n = normalize(stripIndexNoise(isDir ? String(name) : stripExt(name)));
  if (!n) return [];
  const chars = Array.from(n);
  const tokens = new Set();
  for (let j = 0; j + 1 < chars.length; j++) tokens.add('b' + chars[j] + chars[j + 1]);
  return [...tokens];
}
function hash(s){let h=2166136261;for(let i=0;i<s.length;i++)h=Math.imul(h^s.charCodeAt(i),16777619);return h>>>0;}

// ============ 1. 扫 r 行块 ============
const manifest = JSON.parse(fs.readFileSync(path.join(FS_DIR, 'manifest.json'), 'utf8'));
const docMeta = new Map(), keyToDoc = new Map(), docIdPair = new Map();
for (let c = 0; c < Math.ceil(manifest.total / 1000); c++) {
  const f = path.join(FS_DIR, `r${String(c).padStart(5, '0')}.json.gz`);
  if (!fs.existsSync(f)) continue;
  const rows = JSON.parse(zlib.gunzipSync(fs.readFileSync(f)));
  for (let i = 0; i < rows.length; i++) {
    const it = rows[i];
    if (it[5] !== 'local-self-use') continue;
    const docId = c * 1000 + i;
    const name = it[0], id = String(it[1]), isDir = it[2] === 1, p = String(it[6] || '');
    docMeta.set(docId, [name, isDir, p]);
    const key = name + '\u0000' + id;
    if (!keyToDoc.has(key)) keyToDoc.set(key, docId);
    docIdPair.set(docId, [name, id]);
  }
}
console.log(`self-use docMeta: ${docMeta.size} 个`);

// ============ 2. 圈定 scrubDocIds ============
const scrubDocIds = new Set(), scrubIds = new Set();
let scrubDirs = 0, scrubFiles = 0;
const perTarget = new Map(TARGETS.map(t => [t, 0]));
for (const [docId, meta] of docMeta) {
  const p = meta[2];
  const hit = TARGETS.find(t => p === t || p.startsWith(t + '/'));
  if (!hit) continue;
  scrubDocIds.add(docId);
  if (meta[1]) { scrubDirs++; scrubIds.add(docIdPair.get(docId)[1]); } else scrubFiles++;
  perTarget.set(hit, perTarget.get(hit) + 1);
}
console.log(`待删 docId: ${scrubDocIds.size}（目录 ${scrubDirs} / 文件 ${scrubFiles}），目录 id ${scrubIds.size}`);
for (const t of TARGETS) if (perTarget.get(t) === 0) throw new Error(`前缀无匹配，已中止: ${t}`);

// ============ 3. 加载桶，解除浏览链 ============
const buckets = new Map(), entries = new Map(), entryBucket = new Map();
for (const f of fs.readdirSync(BUCKET_DIR)) {
  if (!/^b\d{3}\.json$/.test(f)) continue;
  const name = f.replace('.json', '');
  buckets.set(name, JSON.parse(fs.readFileSync(path.join(BUCKET_DIR, f), 'utf8')));
}
for (const [name, bucket] of buckets) {
  if (bucket.refs && Object.keys(bucket.refs).length) throw new Error(`桶 ${name} 含 refs，未支持`);
  for (const [key, entry] of Object.entries(bucket.entries || {})) {
    const id = key.slice('local-self-use:'.length);
    entries.set(id, entry.data);
    entryBucket.set(id, name);
  }
}
const dirtyBuckets = new Set(), removedEntryKeys = new Set();
let removedParentRows = 0;
for (const [id, data] of entries) {
  let changed = false;
  const keep = [];
  for (const row of data) {
    const docId = keyToDoc.get(row[0] + '\u0000' + String(row[1]));
    if (docId !== undefined && scrubDocIds.has(docId)) { changed = true; removedParentRows++; continue; }
    keep.push(row);
  }
  if (changed) { data.length = 0; data.push(...keep); dirtyBuckets.add(entryBucket.get(id)); }
}
for (const docId of scrubDocIds) {
  const pair = docIdPair.get(docId);
  if (!pair) continue;
  const id = pair[1];
  if (entries.has(id) && entryBucket.has(id)) { removedEntryKeys.add(id); dirtyBuckets.add(entryBucket.get(id)); }
}
console.log(`桶改动 ${dirtyBuckets.size} 个；父行移除 ${removedParentRows}；孤儿 entry ${removedEntryKeys.size}`);
if (removedEntryKeys.size !== scrubIds.size) console.log(`  注意: 期望孤儿 ${scrubIds.size}，实际 ${removedEntryKeys.size}`);

// ============ 4. posting scrub ============
const perShard = new Map();
for (const d of scrubDocIds) {
  const meta = docMeta.get(d);
  if (!meta) continue;
  for (const token of tokensOf(meta[0], meta[1])) {
    const shardNo = hash(token) % 2048;
    let m = perShard.get(shardNo);
    if (!m) perShard.set(shardNo, (m = new Map()));
    let s = m.get(token);
    if (!s) m.set(token, (s = new Set()));
    s.add(d);
  }
}
console.log(`posting scrub: 涉及 ${perShard.size} 个分片`);
let removedPostings = 0, missPostings = 0, removedTokens = 0, writtenShards = 0;
for (const [shardNo, tokenMap] of perShard) {
  const f = path.join(FS_DIR, `p${String(shardNo).padStart(4, '0')}.json.gz`);
  if (!fs.existsSync(f)) continue;
  const shard = JSON.parse(zlib.gunzipSync(fs.readFileSync(f)));
  let dirty = false;
  for (const [token, docIds] of tokenMap) {
    const entry = shard[token];
    if (!entry) { missPostings += docIds.size; continue; }
    const bytes = Buffer.from(entry[1], 'base64');
    const list = [];
    let value = 0, shift = 0, previous = 0;
    for (let i = 0; i < bytes.length; i++) {
      value |= (bytes[i] & 127) << shift;
      if (bytes[i] & 128) shift += 7;
      else { previous += value; list.push(previous); value = 0; shift = 0; }
    }
    const filtered = list.filter(x => !docIds.has(x));
    removedPostings += list.length - filtered.length;
    missPostings += docIds.size - (list.length - filtered.length);
    if (filtered.length === list.length) continue;
    dirty = true;
    if (!filtered.length) { delete shard[token]; removedTokens++; continue; }
    const out = []; let prev = 0;
    for (const id2 of filtered) { let n2 = id2 - prev; prev = id2; while (n2 >= 128) { out.push((n2 & 127) | 128); n2 = Math.floor(n2 / 128); } out.push(n2); }
    entry[0] = filtered.length;
    entry[1] = Buffer.from(out).toString('base64');
  }
  if (dirty && APPLY) { fs.writeFileSync(f, zlib.gzipSync(Buffer.from(JSON.stringify(shard)))); writtenShards++; }
}
console.log(`posting scrub: 移除 ${removedPostings} 项、删空 token ${removedTokens}、未命中 ${missPostings}、写入分片 ${APPLY ? writtenShards : '(dry-run)'}`);

// ============ 5. directories.bin 清位 ============
const dirFile = path.join(FS_DIR, 'directories.bin');
const bits = fs.readFileSync(dirFile);
let cleared = 0;
for (const d of scrubDocIds) {
  const meta = docMeta.get(d);
  if (!meta || !meta[1]) continue;
  const mask = 1 << (d & 7);
  if (bits[d >>> 3] & mask) { bits[d >>> 3] &= ~mask; cleared++; }
}
console.log(`directories.bin: 清除 ${cleared} 个目录位`);

// ============ 6. child-index / site-data / bootstrap ============
const ciFiles = new Map();
let ciRemoved = 0;
for (const f of fs.readdirSync(CHILD_INDEX_DIR)) {
  if (!/^i\d{3}\.json$/.test(f)) continue;
  const j = JSON.parse(fs.readFileSync(path.join(CHILD_INDEX_DIR, f), 'utf8'));
  let dirty = false;
  for (const k of Object.keys(j)) {
    if (removedEntryKeys.has(k.slice('local-self-use:'.length))) { delete j[k]; ciRemoved++; dirty = true; }
  }
  if (dirty) ciFiles.set(f, j);
}
console.log(`child-index: ${ciFiles.size} 个文件，删除 ${ciRemoved} 条映射`);
const siteData = JSON.parse(fs.readFileSync(path.join(root, 'data/site-data.json'), 'utf8'));
let sdRemoved = 0;
for (const k of Object.keys(siteData.childFiles || {})) {
  if (removedEntryKeys.has(k.slice('local-self-use:'.length))) { delete siteData.childFiles[k]; sdRemoved++; }
}
siteData.generatedAt = new Date().toISOString();
console.log(`site-data childFiles: 删除 ${sdRemoved} 个键`);

// ============ 7. 统计/版本/删除语义登记 ============
const newManifest = {
  ...manifest,
  version: NEW_VERSION,
  folders: manifest.folders - scrubDirs,
  files: manifest.files - scrubFiles,
  tokens: manifest.tokens - removedTokens,
};
console.log(`manifest: folders ${manifest.folders}->${newManifest.folders}, files ${manifest.files}->${newManifest.files}, tokens ${manifest.tokens}->${newManifest.tokens}`);
const topMetaPath = path.join(root, 'data/search-manifest.json');
const topMeta = JSON.parse(fs.readFileSync(topMetaPath, 'utf8'));

function bumpInFile(file, pairs) {
  let s = fs.readFileSync(file, 'utf8');
  for (const [from, to] of pairs) {
    if (!s.includes(from)) throw new Error(`${file} 里找不到 ${from}`);
    s = s.replace(from, to);
  }
  fs.writeFileSync(file, s);
}

if (!APPLY) { console.log('--- DRY-RUN 结束，加 --apply 实际执行 ---'); process.exit(0); }

// ===== APPLY =====
for (const name of dirtyBuckets) {
  const b = buckets.get(name);
  for (const id of removedEntryKeys) delete b.entries['local-self-use:' + id];
  fs.writeFileSync(path.join(BUCKET_DIR, name + '.json'), JSON.stringify(b));
}
fs.writeFileSync(dirFile, bits);
for (const [f, j] of ciFiles) fs.writeFileSync(path.join(CHILD_INDEX_DIR, f), JSON.stringify(j));
fs.writeFileSync(path.join(root, 'data/site-data.json'), JSON.stringify(siteData));
{
  const bootPath = path.join(root, 'data/bootstrap-data.js');
  const bootText = fs.readFileSync(bootPath, 'utf8');
  const bm = bootText.match(/^(window\.YYDOCX_DATA = )(\{.*?\})(;?\s*)$/s);
  if (!bm) throw new Error('bootstrap-data.js 格式不符合预期');
  const bootData = JSON.parse(bm[2]);
  bootData.info = siteData.info;
  bootData.root = siteData.root;
  bootData.children = siteData.children;
  bootData.generatedAt = siteData.generatedAt;
  bootData.childFiles = {};
  fs.writeFileSync(bootPath, bm[1] + JSON.stringify(bootData) + (bm[3] || ';\n'));
}
fs.writeFileSync(path.join(FS_DIR, 'manifest.json'), JSON.stringify(newManifest));
topMeta.version = NEW_VERSION;
topMeta.updatedAt = new Date().toISOString();
topMeta.folders = newManifest.folders;
topMeta.files = newManifest.files;
fs.writeFileSync(topMetaPath, JSON.stringify(topMeta));
bumpInFile(path.join(root, 'script.js'), [
  [`const CLIENT_VERSION = "${OLD_VERSION}";`, `const CLIENT_VERSION = "${NEW_VERSION}";`],
  [`const FAST_SEARCH_INDEX_VERSION = "${OLD_VERSION}";`, `const FAST_SEARCH_INDEX_VERSION = "${NEW_VERSION}";`],
  [`const CHILD_INDEX_VERSION = "${OLD_VERSION}";`, `const CHILD_INDEX_VERSION = "${NEW_VERSION}";`],
]);
bumpInFile(path.join(root, 'index.html'), [
  [`./data/bootstrap-data.js?v=${OLD_VERSION}`, `./data/bootstrap-data.js?v=${NEW_VERSION}`],
  [`<script src="./script.js?v=${OLD_VERSION}"></script>`, `<script src="./script.js?v=${NEW_VERSION}"></script>`],
]);
bumpInFile(path.join(root, 'tools/rebuild-postings.mjs'), [
  [`const NEW_VERSION = '${OLD_VERSION}';`, `const NEW_VERSION = '${NEW_VERSION}';`],
  // 固化删除语义：42 个路径前缀登记进 DELETED_PATH_PREFIXES
  [`const DEL_CATS_50 =`, `const XIAOE_DEDUP_PREFIXES = [\n${TARGETS.map(t => '  ' + JSON.stringify(t)).join(',\n')}\n];\nconst DEL_CATS_50 =`],
  [`return DELETED_PATH_PREFIXES.some(`, `return [...DELETED_PATH_PREFIXES, ...XIAOE_DEDUP_PREFIXES].some(`],
]);
// merge 脚本下次导入时源串对齐当前磁盘版本
bumpInFile(path.join(root, 'tools/merge-selfuse-incremental.js'), [
  [`const NEW_VERSION = '${OLD_VERSION}';`, `const NEW_VERSION = '${NEW_VERSION}';`],
  ['const CLIENT_VERSION = "20261224-cctalk-inc-1";', `const CLIENT_VERSION = "${NEW_VERSION}";`],
  ['const FAST_SEARCH_INDEX_VERSION = "20261224-cctalk-inc-1";', `const FAST_SEARCH_INDEX_VERSION = "${NEW_VERSION}";`],
  ['const CHILD_INDEX_VERSION = "20261224-cctalk-inc-1";', `const CHILD_INDEX_VERSION = "${NEW_VERSION}";`],
  ['./data/bootstrap-data.js?v=20261224-cctalk-inc-1', `./data/bootstrap-data.js?v=${NEW_VERSION}`],
  ['<script src="./script.js?v=20261224-cctalk-inc-1"></script>', `<script src="./script.js?v=${NEW_VERSION}"></script>`],
  ["const NEW_VERSION = '20261224-cctalk-inc-1';", `const NEW_VERSION = '${NEW_VERSION}';`],
]);
console.log(`--- APPLY 完成: 桶 ${dirtyBuckets.size}、child-index ${ciFiles.size}、posting 分片 ${writtenShards}、版本 ${NEW_VERSION} ---`);
