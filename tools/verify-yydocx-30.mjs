// 校验「30」导入结果：root / 浏览层 / bootstrap / 索引 / 新内容可搜
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const site = JSON.parse(read('data/site-data.json'));
const bootText = read('data/bootstrap-data.js');
const boot = JSON.parse(bootText.match(/window\.YYDOCX_DATA = (\{.*?\});?\s*$/s)[1]);
const manifest = JSON.parse(read('data/fast-search/manifest.json'));
const tree = JSON.parse(read('data/yydocx-30-tree.json'));

let fail = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fail++; };

const r30 = site.root.find(r => r.pathId === 'local-30' && String(r.associationFileId) === '30');
ok(Boolean(r30), 'site-data root 含顶层「30」');
ok(Boolean(boot.root.find(r => r.pathId === 'local-30' && String(r.associationFileId) === '30')), 'bootstrap root 含顶层「30」');
ok(site.root.length === boot.root.length, `root 数量一致 (${site.root.length} vs ${boot.root.length})`);
ok(site.childFiles['local-30:30'] !== undefined, 'childFiles 含 local-30:30');

const key30 = 'local-30:30';
const file30 = site.childFiles[key30];
const c30 = JSON.parse(read('data/' + file30));
ok(Array.isArray(c30.data) && c30.data.length === 5, `「30」children 含 5 个更新目录 (${c30.data?.length})`);
const targetNames = c30.data.map(r => r[0]).sort();
const expectNames = tree.targets.map(t => t.name).sort();
ok(JSON.stringify(targetNames) === JSON.stringify(expectNames), `5 个目录名匹配: ${targetNames.join(', ')}`);

// 每个 target 的 childFiles 与 children 文件存在且非空
let childrenOk = 0, childrenEmpty = 0;
for (const t of tree.targets) {
  const key = `${t.pathId}:${t.fileId}`;
  const f = site.childFiles[key];
  if (!f || !fs.existsSync(path.join(root, 'data', f))) { console.log('FAIL 缺 children: ' + key); fail++; continue; }
  const j = JSON.parse(read('data/' + f));
  if (Array.isArray(j.data) && j.data.length > 0) childrenOk++; else childrenEmpty++;
}
ok(childrenOk === 5 && childrenEmpty === 0, `5 个更新目录 children 均非空 (${childrenOk} ok / ${childrenEmpty} empty)`);

// child-index 映射存在
const idxFile = 'i' + String((() => { let h = 2166136261; for (const c of key30) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; })() % 256).padStart(3, '0') + '.json';
const idx = JSON.parse(read('data/child-index/' + idxFile));
ok(idx[key30] === file30, `child-index ${idxFile} 含 local-30:30 映射`);

// 索引：统计 /30/ 路径的 r 行
const fsDir = path.join(root, 'data/fast-search');
const blocks = fs.readdirSync(fsDir).filter(f => /^r\d{5}\.json\.gz$/.test(f)).sort();
let rows30 = 0, dirs30 = 0, files30 = 0;
const sampleNames = [];
for (const f of blocks) {
  const rows = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(fsDir, f))).toString());
  for (const r of rows) {
    if (r[0] !== 1 || !String(r[2] || '').startsWith('/30/')) continue;
    rows30++;
    if (r[6]) dirs30++; else files30++;
    if (sampleNames.length < 5) sampleNames.push(r[1]);
  }
}
ok(rows30 > 1000, `索引含 /30/ 路径 ${rows30} 行（目录 ${dirs30} / 文件 ${files30}）`);
ok(rows30 >= Object.keys(tree.nodes).length - 1, `r 行数覆盖抓取节点 (${rows30} vs ${Object.keys(tree.nodes).length - 1})`);

// 抽查 5 个顶层目录在 posting 中命中
function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; }
const probes = ['2026', '急救', '保命'];
for (const q of probes) {
  const token = 'b' + q.slice(0, 1) + q.slice(1, 2);
  const shardFile = path.join(fsDir, `p${String(hash(token) % manifest.shardCount).padStart(4, '0')}.json.gz`);
  const shard = JSON.parse(zlib.gunzipSync(fs.readFileSync(shardFile)).toString());
  ok(Boolean(shard[token]), `posting 含 token ${token}`);
}

console.log(`\nmanifest: version=${manifest.version} total=${manifest.total} folders=${manifest.folders} tokens=${manifest.tokens}`);
console.log(fail ? `\n${fail} 项失败` : '\n全部通过');
process.exit(fail ? 1 : 0);
