// 把「├── 格式、无根名」的百度网盘目录树变换成 merge-selfuse-incremental.js 可吃的树：
//   <root> > <cat> > 原顶层节点 > ...
// 用法：node tools/transform-momududu-tree.mjs <src> <out> [root] [cat]
// 目录/文件判定：结尾带 .字母开头扩展名 的视为文件，其余为目录（避免 9.25 这类日期结尾目录被误判）。
import fs from 'node:fs';
const src = process.argv[2] || 'G:/BaiduNetdiskDownload/墨督督_文件目录.txt';
const out = process.argv[3] || 'D:/Temp/tree-momududu.txt';
const rootName = process.argv[4] || '教育';
const catName = process.argv[5] || '墨督督';
const lines = fs.readFileSync(src, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
const result = [rootName, `├─${catName}`];
let dirs = 0, files = 0;
for (let i = 1; i < lines.length; i++) {
  const line = lines[i];
  if (!line.trim()) continue;
  const m = /^((?:│   |    )*)├── (.+)$/.exec(line);
  if (!m) throw new Error(`第 ${i + 1} 行格式不符合预期: ${line.slice(0, 80)}`);
  const indent = m[1], name = m[2];
  const isFile = /\.[A-Za-z][A-Za-z0-9]{0,7}$/.test(name);
  result.push('│   ' + indent + (isFile ? '  ' : '├─') + name);
  if (isFile) files++; else dirs++;
}
fs.writeFileSync(out, result.join('\n') + '\n');
console.log(JSON.stringify({ out, total: result.length - 2, dirs, files }));
