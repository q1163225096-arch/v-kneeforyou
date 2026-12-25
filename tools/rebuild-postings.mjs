// Rebuild ONLY the inverted (posting) layer from the existing row blocks.
// - Strips whitelisted file extensions from the tokenized name (display name in
//   r* blocks is left untouched, so extensions still SHOW in results).
// - Skips posting + directory bitmap for rows whose name is exactly '课程'/'资料'.
// Row blocks (r*) are NOT modified; docId assignment stays aligned with them.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const inDir = path.join(root, 'data/fast-search');
const outDir = path.join(root, 'data/fast-search.new');
fs.mkdirSync(outDir, { recursive: true });

const NEW_VERSION = '20261224-xiaoe-dedup-1';

// ---- display-name substitutions (same as build-fast-search.js) ----
const source = fs.readFileSync(path.join(root, 'script.js'), 'utf8');
const replacements = vm.runInNewContext(
  source.match(/const replacementParts = (\[[\s\S]*?\n  \]);/)[1]
);
const pattern = new RegExp(replacements.map(p => p.join('')).join('|'), 'gi');

const normalize = s =>
  String(s || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

// ---- index noise stripping (【小鹅】[千聊] / 课件 / 资料 / {0} #1# [1] / 00_ 1 - …) ----
// Stripped from the indexed name so no posting is emitted for them (display names
// in r* blocks are left untouched). The SAME rules are applied on the match side
// (search-worker.js) and the query side (script.js) so behaviour stays consistent.
const PLATFORM_TAGS = ['小鹅','目录','B站','CCtalk','学浪','小额','海豚','易知','人人讲','ClassIn','创客','荔枝','短书','海豚知道','伯索云','千聊','钉钉','问到','头条','易知课堂','优课','有赞'];
const BRACKET_TAG_RE = new RegExp('[【\\[]\\s*(?:' + PLATFORM_TAGS.slice().sort((a,b)=>b.length-a.length).map(t=>t.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|') + ')\\s*[】\\]]','gi');
const NOISE_WORD_RE = /课件|资料/g;
const BRACE_NUM_RE = /\{\s*[0-9]+\s*\}/g;
const HASH_NUM_RE = /#[0-9]+#/g;
const BRACKET_NUM_RE = /\[\s*[0-9]+\s*\]/g;
const EMPTY_BRACKET_RE = /[【\[][】\]]/g;
const LEADING_NUM_RE = /^\s*[0-9]+\s*[-_.、,，:：)\]']\s*/;
// 括号内恰好 4 个字符且同时含数字与字母（纯数字/纯字母/含中文/长度非4 一律保留）-> 整段剔除
const PAREN_DIGIT_LETTER_RE = /[（(]([0-9A-Za-z]{4})[）)]/g;
// 表面分辨率标识：1080P/720P/360P/480P/540P/2160P/2K/4K 等，不进索引
const RES_RE = /\b\d{3,4}[Pp]\b|\b[24][Kk]\b/g;
function stripIndexNoise(s) {
  let text = String(s == null ? '' : s)
    .replace(PAREN_DIGIT_LETTER_RE, (m, g) => (/[0-9]/.test(g) && /[A-Za-z]/.test(g) ? '' : m)).replace(RES_RE, '')
    .replace(BRACKET_TAG_RE, '')
    .replace(NOISE_WORD_RE, '')
    .replace(BRACE_NUM_RE, '')
    .replace(HASH_NUM_RE, '')
    .replace(BRACKET_NUM_RE, '').replace(EMPTY_BRACKET_RE, '');
  for (let i = 0; i < 5; i++) {
    const next = text.replace(LEADING_NUM_RE, '');
    if (next === text) break;
    text = next;
  }
  return text;
}

// ---- extension whitelist (common media / doc / archive / image / code) ----
const EXT = new Set([
  'mp4','mkv','avi','mov','wmv','flv','m4v','mpg','mpeg','webm','3gp','ts','m2ts',
  'vob','rm','rmvb','mp3','wav','flac','aac','ogg','oga','m4a','wma','ape','opus',
  'pdf','doc','docx','xls','xlsx','ppt','pptx','txt','rtf','md','csv','epub','mobi',
  'azw','wps','et','dps','pps','pot','key','numbers','pages','log','ini','cfg','yaml',
  'yml','toml','lock','jpg','jpeg','png','gif','bmp','tif','tiff','webp','svg','ico',
  'heic','heif','zip','rar','7z','tar','gz','bz2','xz','iso','dmg','tgz','z','lz',
  'js','ts','json','xml','html','htm','css','py','java','c','cpp','h','hpp','sh',
  'bat','ps1','exe','dll','so','dylib','apk','ipa','bin','dat','db','sqlite','sql',
  'ttf','otf','woff','woff2','eot','psd','ai','eps','indd','cdr','dwg','dxf','blend',
  'obj','fbx','stl','skp','swf','fla','as','swc','ics','vcf','torrent','img','dmg'
]);

// Strip trailing dotted extensions present in EXT (iteratively, e.g. .tar.gz).
function stripExt(raw) {
  let base = String(raw == null ? '' : raw);
  let m;
  while ((m = base.match(/\.([a-z0-9]{1,12})$/i)) && EXT.has(m[1].toLowerCase())) {
    base = base.slice(0, m.index);
  }
  return base;
}

const EXCLUDE = new Set(['课程', '资料']);

const shardCount = 2048;
const rowSize = 1000;
const directoryIds = [];
const postings = new Map();
let total = 0;

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

// block files r00000..r06498
const blocks = fs.readdirSync(inDir)
  .filter(f => /^r\d{5}\.json\.gz$/.test(f))
  .sort();

// 已删除课程：cleanup-classin-one.mjs 当年只清了 posting / 目录位 / 浏览 entry，
// r 行块为了 docId 对齐仍留着原行。全量重建若照常扫描会把这些行重新写回 posting，
// 导致已删除课程「复活」。这里把删除语义固化：永久删除按路径前缀，
// 删后同名重导按旧 docId 段，重建时跳过（只占 docId，不进 posting）。
// 以后再用 cleanup 类脚本删课，务必同步在这里登记前缀或 docId 段。
const DELETED_PATH_PREFIXES = [
  '/自用/其它/【ClassIn】27国省考导氮快申论全程班二期',
  // 20261208：用户截图确认「自用/绘画」下这个带「可删-185已有」前缀的目录是重复副本，
  // 已用 cleanup-dup-canvas.mjs 删除（不带前缀的同名目录保留）。docId 7647794 起，
  // 大于 OLD_TOTAL_20261208，不受全删规则覆盖，必须按路径前缀固化删除语义。
  '/自用/绘画/(可删-185已有)【小鹅】【组合课】透视与结构（总第23期）+素描与色彩（总第24期）'
];
// 20261204：爱问云/历史课堂_9226602 先删后用新树重导同名目录，不能按路径前缀排除
// （会把新行一起干掉），改为按旧 docId 段排除；新行从 total 之后追加，不受影响。
const DELETED_ROW_ID_RANGES = [[3234271, 3234533]];
// 20261208：用户要求清空「50」12 个子目录 + 清空全部 self-use。
// r 行块留占位，重建时按 docId 段/分类排除；新导入的 self-use 行从 oldTotal 之后追加，不受影响。
const OLD_TOTAL_20261208 = 6728796;
const XIAOE_DEDUP_PREFIXES = [
  "/自用/其它/中医的价值观与方法论",
  "/自用/其它/智慧生活，当归健康（第一季）--饮食生活起居（网络班）",
  "/自用/其它/有声书 《精神健康讲记》",
  "/自用/其它/应季顺养之春季篇",
  "/自用/其它/王超丨智慧生活，当归健康",
  "/自用/其它/孙鹏飞丨解密圆运动（赠送补遗课程）",
  "/自用/其它/尚旭丨解密中医源代码",
  "/自用/其它/上平素描基础系统班",
  "/自用/其它/潘毅 周易与中医",
  "/自用/其它/萌系少女插画入门基础课（黑猫拿拿）",
  "/自用/其它/六科联报特惠（中综强化飞跃系列课）",
  "/自用/其它/六科联报特惠（中综基础精讲系列课程）",
  "/自用/其它/零起点学中医 三期",
  "/自用/其它/李中正丨走进《黄帝内经》•灵枢篇",
  "/自用/其它/李杭洲、夏洁楠丨零起点学中医育儿",
  "/自用/其它/古代中医基础入门先导课",
  "/自用/其它/愤怒的调音师 音响中级课程",
  "/自用/其它/电工视频课程",
  "/自用/其它/车尔尼练习曲849",
  "/自用/其它/sps在脊柱侧弯中的运用",
  "/自用/其它/PLC变频器通讯视频课程",
  "/自用/其它/IPAD插画-10期作业课",
  "/自用/其它/2026年中西医医师资格【高端取证班】",
  "/自用/其它/0714期正式课2025",
  "/自用/其它/30天【男颜之瘾】男头团练课-塔集社",
  "/自用/其它/54期 3D游戏建模次世代基础班",
  "/自用/其它/26年中西医【考点精讲班Ⅰ】中医基础",
  "/自用/其它/26年中西医【考点精讲班Ⅱ】中西医临床",
  "/自用/其它/26年中西医【技能特训营Ⅱ】第二站中医操作",
  "/自用/其它/26年中西医【技能专项直播】",
  "/自用/其它/26年中西医【技能特训营Ⅲ】第三站西医操作",
  "/自用/其它/26年中西医【技能特训营Ⅰ】第一站病例分析",
  "/自用/其它/20期 3D游戏建模次世代角色班",
  "/自用/其它/19期 3D游戏建模次世代角色班",
  "/自用/其它/【真题串讲】近13年中综真题讲解（2010-2022）",
  "/自用/其它/【月卡】健衡康复圈月度会员2.0",
  "/自用/其它/【塔集社】茶话会",
  "/自用/其它/【合辑】中医考研学霸上岸经验分享（80多位学长学姐语音分享）",
  "/自用/其它/《零起点学中医》三期大专栏",
  "/自用/其它/《楚颂》三导师大曲特训营",
  "/自用/其它/高尔机学院Solidworks实战教学（第八期）",
  "/自用/其它/Materials Studio专题培训：锂电池液态_固态电解质计算"
];
const DEL_CATS_50 = new Set([11001, 10864, 10865, 10866, 10867, 10863, 10868, 10869, 10870, 10874, 10872, 10873]);
function isDeletedRow(item, local, docId) {
  // 20261208 全删 self-use：只删旧 total 以下的旧行，新重导的 self-use 行(docId>=oldTotal)保留
  if (local && docId < OLD_TOTAL_20261208) return true;
  // 20261208 删「50」的 12 个 category（保留 10871）
  if (!local && DEL_CATS_50.has(item[4])) return true;
  if (local && DELETED_ROW_ID_RANGES.some(([a, b]) => docId >= a && docId <= b)) return true;
  if (!local) return false;
  const p = String(item[6] || '');
  return [...DELETED_PATH_PREFIXES, ...XIAOE_DEDUP_PREFIXES].some(prefix => p === prefix || p.startsWith(prefix + '/'));
}

let excluded = 0;
for (const f of blocks) {
  const blockNo = Number(f.slice(1, 6));
  const rows = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(inDir, f))).toString());
  for (let rowNo = 0; rowNo < rows.length; rowNo++) {
    const item = rows[rowNo];
    const docId = blockNo * 1000 + rowNo;
    const remote = item[0] === 1;
    const local = item[5] === 'local-self-use';
    if (isDeletedRow(item, local, docId)) { total++; excluded++; continue; }
    const raw = remote ? (item[1] || '') : item[0];
    const base = local ? raw : String(raw).replace(pattern, 'kneeforyou');
    // 顺序很重要：必须先 stripExt 再 stripIndexNoise。
    // 反过来会把「10_010.mp4」里的点号连同编号一起吃掉，剩下裸 "mp4"，
    // 而 stripExt 只剥末尾带点的扩展名 → "mp4" 被当成普通词索引，凭空造出大量 bmp token。
    const name = normalize(stripIndexNoise(stripExt(base)));

    if (EXCLUDE.has(name) || !name) {
      // assign docId (keep alignment) but emit nothing -> never searchable.
      // !name：名字被剔空的（如整行只剩【资料】这类标签）同样不进索引，
      // 也不计入 folder/file 统计，否则 folder 数会被空名行撑大。
      total++;
      excluded++;
      continue;
    }

    const chars = Array.from(name);
    // 只建 bigram（b+双字），不再建单字 token（c+单字）：
    // 单字 posting 占近半倒排条目和 113MB，且查询侧 bigram 优先，单字几乎不走。
    // 查询侧字符级回退仍保留：bigram 缺失时会拿不到 c-token，自然退化为全库扫描兜底。
    const tokens = new Set();
    for (let i = 0; i + 1 < chars.length; i++) tokens.add('b' + chars[i] + chars[i + 1]);
    for (const token of tokens) {
      let list = postings.get(token);
      if (!list) postings.set(token, (list = []));
      list.push(total);
    }
    if (remote ? item[6] : item[2]) directoryIds.push(total);
    total++;
  }
}

// ---- encode postings (varint delta + base64), split into shards ----
function encode(list) {
  const bytes = [];
  let previous = 0;
  for (const id of list) {
    let n = id - previous;
    previous = id;
    while (n >= 128) {
      bytes.push((n & 127) | 128);
      n = Math.floor(n / 128);
    }
    bytes.push(n);
  }
  return Buffer.from(bytes).toString('base64');
}
const buckets = Array.from({ length: shardCount }, () => Object.create(null));
for (const [token, list] of postings) {
  buckets[hash(token) % shardCount][token] = [list.length, encode(list)];
}
for (let i = 0; i < shardCount; i++) {
  fs.writeFileSync(
    path.join(outDir, `p${String(i).padStart(4, '0')}.json.gz`),
    zlib.gzipSync(JSON.stringify(buckets[i]), { level: 9 })
  );
}

const dirBits = Buffer.alloc(Math.ceil(total / 8));
for (const id of directoryIds) dirBits[id >>> 3] |= 1 << (id & 7);
fs.writeFileSync(path.join(outDir, 'directories.bin'), dirBits);

const manifest = {
  format: 'bigram-postings-v1',
  version: NEW_VERSION,
  total,
  folders: directoryIds.length,
  files: total - directoryIds.length,
  rowSize,
  rowChunks: blocks.length,
  shardCount,
  tokens: postings.size
};
fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest));

// keep top-level search-manifest in sync (harmless consistency)
const topMeta = JSON.parse(fs.readFileSync(path.join(root, 'data/search-manifest.json'), 'utf8'));
topMeta.version = NEW_VERSION;
topMeta.updatedAt = new Date().toISOString();
topMeta.total = total;
topMeta.folders = directoryIds.length;
topMeta.files = total - directoryIds.length;
fs.writeFileSync(path.join(root, 'data/search-manifest.json'), JSON.stringify(topMeta));

console.log(JSON.stringify({
  total, folders: directoryIds.length, files: total - directoryIds.length,
  shards: shardCount, tokens: postings.size, excluded, blocks: blocks.length
}));
