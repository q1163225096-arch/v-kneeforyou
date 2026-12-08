// 大规模清创（20261208）：
//  1) 「50」目录（首页 local-50:50）13 个子目录中删 12 个，只保留「分类课程[有水印]」(category 10871)
//  2) 「自用」(local-self-use) 全部 11 个分类清空（用户确认全删，含「教程」）
// 机制：r 行块保留占位（docId 对齐不变），只清 posting / directories.bin 位 / 浏览层 entry。
// 之后用 20261208 新树通过 merge-selfuse-incremental.js 重导 self-use。
//
// 用法: node tools/cleanup-selfuse-and-50.mjs [--apply]
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const APPLY = process.argv.includes('--apply');
const FS_DIR = path.join(root, 'data/fast-search');
const BUCKET_DIR = path.join(root, 'data/self-use/children');
const SITE_DATA = path.join(root, 'data/site-data.json');

// 要删的「50」子目录 category（保留 10871）
const DEL_CATS = new Set([11001, 10864, 10865, 10866, 10867, 10863, 10868, 10869, 10870, 10874, 10872, 10873]);

// —— token 管线（与 worker / rebuild 同源，只建 bigram）——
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
const EXT = new Set(['mp4','mkv','avi','mov','wmv','flv','m4v','mpg','mpeg','webm','3gp','ts','m2ts','vob','rm','rmvb','mp3','wav','flac','aac','ogg','oga','m4a','wma','ape','opus','pdf','doc','docx','xls','xlsx','ppt','pptx','txt','rtf','md','csv','epub','mobi','azw','wps','et','dps','pps','pot','key','numbers','pages','log','ini','cfg','yaml','yml','toml','lock','jpg','jpeg','png','gif','bmp','tif','tiff','webp','svg','ico','heic','heif','zip','rar','7z','tar','gz','bz2','xz','iso','dmg','tgz','z','lz','js','ts','json','xml','html','htm','css','py','java','c','cpp','h','hpp','sh','bat','ps1','exe','dll','so','dylib','apk','ipa','bin','dat','db','sqlite','sql','ttf','otf','woff','woff2','eot','psd','ai','eps','indd','cdr','dwg','dxf','blend','obj','fbx','stl','skp','swf','fla','as','swc','ics','vcf','torrent','img']);
function stripExt(raw){let b=String(raw==null?'':raw);let m;while((m=b.match(/\.([a-z0-9]{1,12})$/i))&&EXT.has(m[1].toLowerCase()))b=b.slice(0,m.index);return b;}
// 与 rebuild-postings.mjs 完全同源：remote 名先做替换，再 stripExt → stripIndexNoise。
const vm = await import('node:vm');
const scriptSource = fs.readFileSync(path.join(root, 'script.js'), 'utf8');
const replacements = vm.runInNewContext(
  scriptSource.match(/const replacementParts = (\[[\s\S]*?\n  \]);/)[1]
);
const pattern = new RegExp(replacements.map(p => p.join('')).join('|'), 'gi');
const EXCLUDE = new Set(['课程', '资料']);
function tokensOf(item) {
  const remote = item[0] === 1;
  const local = item[5] === 'local-self-use';
  let raw;
  if (local) raw = String(item[0] == null ? '' : item[0]);
  else if (remote) raw = String(item[1] || '');
  else return [];
  const base = local ? raw : String(raw).replace(pattern, 'kneeforyou');
  const name = normalize(stripIndexNoise(stripExt(base)));
  if (EXCLUDE.has(name) || !name) return [];
  const chars = Array.from(name);
  const tokens = new Set();
  for (let j = 0; j + 1 < chars.length; j++) tokens.add('b' + chars[j] + chars[j + 1]);
  return [...tokens];
}
function hash(s){let h=2166136261;for(let i=0;i<s.length;i++)h=Math.imul(h^s.charCodeAt(i),16777619);return h>>>0;}

// ============ 1. 扫 r 行块，圈定 scrubDocIds ============
console.log('扫描 r 行块，圈定待删 docId...');
const manifest = JSON.parse(fs.readFileSync(path.join(FS_DIR, 'manifest.json'), 'utf8'));
const total = manifest.total;
const scrub = new Set();
let selfRows = 0, catRows = 0, keepRows = 0;
const docMeta = new Map(); // docId -> item（仅待删行，供 token 计算）
for (let c = 0; c < Math.ceil(total / 1000); c++) {
  const f = path.join(FS_DIR, `r${String(c).padStart(5, '0')}.json.gz`);
  if (!fs.existsSync(f)) continue;
  const rows = JSON.parse(zlib.gunzipSync(fs.readFileSync(f)));
  for (let i = 0; i < rows.length; i++) {
    const it = rows[i];
    const docId = c * 1000 + i;
    if (it[5] === 'local-self-use') { scrub.add(docId); docMeta.set(docId, it); selfRows++; continue; }
    const cat = it[4];
    if (cat === 10871) { keepRows++; continue; }
    if (DEL_CATS.has(cat)) { scrub.add(docId); docMeta.set(docId, it); catRows++; }
  }
}
console.log(`self-use 待删 ${selfRows} 行；50 的 12 类待删 ${catRows} 行；保留 10871 ${keepRows} 行；合计 scrub ${scrub.size}`);

// ============ 2. 浏览层：清 u0 子项 + 50 的 12 项 ============
console.log('准备浏览层清理...');
const buckets = new Map();
for (const f of fs.readdirSync(BUCKET_DIR)) {
  if (!/^b\d{3}\.json$/.test(f)) continue;
  buckets.set(f.replace('.json', ''), JSON.parse(fs.readFileSync(path.join(BUCKET_DIR, f), 'utf8')));
}
let u0Bucket = null, u0Entry = null;
for (const [name, b] of buckets) {
  if (b.entries && b.entries['local-self-use:0']) { u0Bucket = name; u0Entry = b.entries['local-self-use:0'].data; break; }
}
console.log('u0 子项数:', u0Entry ? u0Entry.length : 0);

const sd = JSON.parse(fs.readFileSync(SITE_DATA, 'utf8'));
const fifty = sd.children && sd.children['local-50:50'];
console.log('local-50:50 子项数:', fifty ? fifty.data.length : 0);

if (!APPLY) { console.log('--- DRY-RUN 结束，加 --apply 实际执行 ---'); process.exit(0); }

// ============ APPLY ============
// 2a. 清空 u0 全部子项（self-use 全删）
if (u0Entry) { u0Entry.length = 0; fs.writeFileSync(path.join(BUCKET_DIR, u0Bucket + '.json'), JSON.stringify(buckets.get(u0Bucket))); }
console.log('✓ 已清空 u0 子项');

// 2b. 50 只留 10871
if (fifty) {
  fifty.data = fifty.data.filter(r => String(r.associationFileId || '').includes('10871') || String(r.pathId || '') === 'dirts-10871');
  fs.writeFileSync(SITE_DATA, JSON.stringify(sd));
  console.log('✓ 50 子项保留', fifty.data.length, '项:', fifty.data.map(r => r.displayName || r.title).join(', '));
}

// 2c. 删 self-use 桶 entry（全部，回滚靠备份）；保留空 u0 entry
let removedEntries = 0;
for (const [name, b] of buckets) {
  if (!b.entries) continue;
  let dirty = false;
  for (const key of Object.keys(b.entries)) {
    if (key === 'local-self-use:0') continue;
    delete b.entries[key]; removedEntries++; dirty = true;
  }
  if (dirty) fs.writeFileSync(path.join(BUCKET_DIR, name + '.json'), JSON.stringify(b));
}
console.log('✓ 已删 self-use 桶 entry', removedEntries, '个');

// 2d. site-data childFiles 中 local-self-use:* 映射清掉（保留 0）
let removedChildFiles = 0;
for (const key of Object.keys(sd.childFiles || {})) {
  if (key.startsWith('local-self-use:') && key !== 'local-self-use:0') { delete sd.childFiles[key]; removedChildFiles++; }
}
fs.writeFileSync(SITE_DATA, JSON.stringify(sd));
console.log('✓ 已删 childFiles 映射', removedChildFiles, '个');

console.log('--- APPLY 完成（仅浏览层；posting 由 rebuild-postings.mjs 全量重建清除）---');
