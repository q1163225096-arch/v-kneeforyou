// 把 site-data.json 的 root/children/info/generatedAt 同步进 bootstrap-data.js。
// bootstrap 里的 childFiles 保持空（前端从 child-index 动态取），避免文件膨胀到几十 MB。
// 生产前端 100% 读 window.YYDOCX_DATA（即 bootstrap-data.js），所以改了 site-data.json
// 里的内联 children（如 local-50:50）后必须跑本工具，否则线上看到的还是旧数据。
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const sitePath = path.join(root, 'data/site-data.json');
const bootPath = path.join(root, 'data/bootstrap-data.js');

const sd = JSON.parse(fs.readFileSync(sitePath, 'utf8'));
const boot = fs.readFileSync(bootPath, 'utf8');
const m = boot.match(/^(window\.YYDOCX_DATA = )(\{.*?\})(;?\s*)$/s);
if (!m) throw new Error('bootstrap-data.js 格式不符合预期');
const bd = JSON.parse(m[2]);
const tail = m[3] || ';\n'; // 保留原结尾（分号/换行），不要拼 undefined
const before = bd.children && bd.children['local-50:50'] ? bd.children['local-50:50'].data.length : 0;
bd.info = sd.info;
bd.root = sd.root;
bd.children = sd.children;
bd.generatedAt = sd.generatedAt;
bd.childFiles = {};
fs.writeFileSync(bootPath, m[1] + JSON.stringify(bd) + tail);
const after = bd.children['local-50:50'] ? bd.children['local-50:50'].data.length : 0;
console.log(`bootstrap 同步完成：local-50:50 子项 ${before} -> ${after}；root=${bd.root.length}`);
