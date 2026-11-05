// 备份数据库：npm run backup [目标文件]
// 服务正在运行时也可以用。VACUUM INTO 会生成一份完整、一致的数据库副本，不会读到写了一半的数据。
// 照片是普通文件，另外用 tar 或复制备份（见 deploy/README.md）。
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR, DB_FILE } from './paths.ts';

if (!fs.existsSync(DB_FILE)) {
  console.error(`找不到数据库 ${DB_FILE}`);
  process.exit(1);
}

const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
const target = path.resolve(process.argv[2] ?? path.join(DATA_DIR, 'backups', `trip-${stamp}.db`));
if (fs.existsSync(target)) {
  console.error(`${target} 已经存在，换一个文件名`);
  process.exit(1);
}
fs.mkdirSync(path.dirname(target), { recursive: true });

const db = new DatabaseSync(DB_FILE, { readOnly: true });
db.prepare('VACUUM INTO ?').run(target);
db.close();
console.log(`已备份到 ${target}`);
