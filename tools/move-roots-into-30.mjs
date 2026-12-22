// 把首页 root 上除「自用」「50」「30」外的所有顶层目录移入「30」。
// - 从 site-data.json root 移除这些顶层项
// - 追加到「30」的 children 文件（已存在的 key 跳过，避免重名副本）
// - 同步 bootstrap-data.js
// - 只升客户端版本，不动 fast-search 索引（这些目录的索引行路径已是 /30/... 或无独立行）
//
// 用法：node tools/move-roots-into-30.mjs [--apply]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APPLY = process.argv.includes('--apply');
const NEW_VERSION = '20261222-move-roots-into-30-1';
const SITE_JSON = path.join(root, 'data/site-data.json');
const BOOT_JS = path.join(root, 'data/bootstrap-data.js');

const site = JSON.parse(fs.readFileSync(SITE_JSON, 'utf8'));
const KEEP = new Set(['local-self-use', 'local-50', 'local-30']);
const moving = site.root.filter(r => !KEEP.has(String(r.pathId)));
const r30 = site.root.find(r => String(r.pathId) === 'local-30');
if (!r30) throw new Error('root 中没有「30」');
const file30 = site.childFiles['local-30:30'];
if (!file30) throw new Error('childFiles 中没有 local-30:30');
const c30 = JSON.parse(fs.readFileSync(path.join(root, 'data', file30), 'utf8'));
if (!Array.isArray(c30.data)) throw new Error('「30」children 格式异常');

// 已有 key（1-6 / 9-30 与「30」内同源）
const existingKeys = new Set(c30.data.map(r => `${r[5]}:${r[1]}`));
const toAdd = [], skipped = [];
for (const r of moving) {
  const key = `${r.pathId}:${r.associationFileId}`;
  if (existingKeys.has(key)) { skipped.push(r.title); continue; }
  toAdd.push([r.title || r.name || '', String(r.associationFileId || ''), r.isDir ? 1 : 0,
    r.category || 6, r.size || 0, String(r.pathId || '')]);
}

console.log(`模式: ${APPLY ? 'APPLY' : 'DRY-RUN'}`);
console.log(`root 现有 ${site.root.length} 项；保留 ${KEEP.size} 项（自用/50/30）；待移 ${moving.length} 项`);
console.log(`「30」现有 ${c30.data.length} 个子目录；新增 ${toAdd.length}，跳过已存在 ${skipped.length}（${skipped.join(', ')}）`);
console.log('新增预览:', toAdd.slice(0, 12).map(r => r[0]).join(', '), '...');
console.log('移动后 root 将只剩:', [...KEEP].map(k => site.root.find(r => String(r.pathId) === k)?.title).join(' / '));
console.log('移动后「30」子目录数:', c30.data.length + toAdd.length);

if (!APPLY) { console.log('\n--- DRY-RUN 结束 ---'); process.exit(0); }

// A. 更新「30」children + root
c30.data.push(...toAdd);
fs.writeFileSync(path.join(root, 'data', file30), JSON.stringify(c30));
site.root = site.root.filter(r => KEEP.has(String(r.pathId)));
site.generatedAt = new Date().toISOString();
fs.writeFileSync(SITE_JSON, JSON.stringify(site));
console.log(`A. site-data.json: root ${site.root.length} 项, 「30」children ${c30.data.length} 项`);

// B. 同步 bootstrap-data.js（生产前端读这个）
{
  const text = fs.readFileSync(BOOT_JS, 'utf8');
  const m = text.match(/^(window\.YYDOCX_DATA = )(\{.*?\})(;?\s*)$/s);
  if (!m) throw new Error('bootstrap-data.js 格式异常');
  const bd = JSON.parse(m[2]);
  bd.info = site.info;
  bd.root = site.root;
  bd.children = site.children;
  bd.generatedAt = site.generatedAt;
  bd.childFiles = {};
  fs.writeFileSync(BOOT_JS, m[1] + JSON.stringify(bd) + (m[3] || ';\n'));
  console.log('B. bootstrap-data.js: root/children 已同步');
}

// C. 升版本（纯浏览层改动，不动索引版本）
function bump(file, pairs) {
  let s = fs.readFileSync(file, 'utf8');
  for (const [from, to] of pairs) {
    if (!s.includes(from)) throw new Error(`${file} 找不到 ${from}`);
    s = s.split(from).join(to);
  }
  fs.writeFileSync(file, s);
}
const OLD = '20261216-yydocx-30-1';
bump(path.join(root, 'script.js'), [
  [`const CLIENT_VERSION = "${OLD}";`, `const CLIENT_VERSION = "${NEW_VERSION}";`],
]);
bump(path.join(root, 'index.html'), [
  [`./data/bootstrap-data.js?v=${OLD}`, `./data/bootstrap-data.js?v=${NEW_VERSION}`],
  [`./script.js?v=${OLD}`, `./script.js?v=${NEW_VERSION}`],
]);
console.log('C. 版本升到', NEW_VERSION, '（索引版本不变）');
console.log('\n完成。');
