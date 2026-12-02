// 数据放在哪里。单独成文件，备份脚本只需要路径，不必打开数据库。
import path from 'node:path';

// 默认放在项目里的 data/；服务器上用 DATA_DIR 指到代码目录之外，更新代码不会碰到照片。
export const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.resolve(import.meta.dirname, '..', 'data');
export const PHOTO_DIR = path.join(DATA_DIR, 'photos');
export const LEDGER_ATTACHMENT_DIR = path.join(DATA_DIR, 'ledger-attachments');
export const DB_FILE = path.join(DATA_DIR, 'trip.db');
/** 换成 SQLite 之前的数据文件。数据库还没有房间时导入一次，之后不再读取，文件保留不动。 */
export const LEGACY_JSON = path.join(DATA_DIR, 'db.json');
