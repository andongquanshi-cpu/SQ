// 持久化：SQLite 数据库（data/trip.db）存账号、房间、照片信息、备注和标签；照片本身按 id 存成 JPEG 文件。
// 用 Node 自带的 node:sqlite，不需要装别的包。所有写操作都在事务里完成，要么全部生效，要么全部不生效。
import fs from 'node:fs';
import crypto from 'node:crypto';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { DB_FILE, LEGACY_JSON, PHOTO_DIR } from './paths.ts';
import { MIGRATIONS } from './schema.ts';
import { importLegacyJson } from './legacy-import.ts';
import { HttpError } from './http.ts';

export { DATA_DIR, PHOTO_DIR } from './paths.ts';

export function randomId(bytes = 16): string {
  return crypto.randomBytes(bytes).toString('hex');
}

export function now(): string {
  return new Date().toISOString();
}

fs.mkdirSync(PHOTO_DIR, { recursive: true });
export const db = new DatabaseSync(DB_FILE);
// WAL：服务在写的时候，备份和查看工具也能同时读。foreign_keys：引用不存在的用户或照片时直接报错。
db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

const statements = new Map<string, StatementSync>();
function stmt(sql: string): StatementSync {
  let s = statements.get(sql);
  if (!s) { s = db.prepare(sql); statements.set(sql, s); }
  return s;
}

/** 查一行；查不到返回 undefined。T 是调用方期望的行结构，列名要和 SQL 里的别名一致。 */
export function one<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
  return stmt(sql).get(...params) as T | undefined;
}

export function all<T>(sql: string, ...params: SQLInputValue[]): T[] {
  return stmt(sql).all(...params) as T[];
}

export function run(sql: string, ...params: SQLInputValue[]): number {
  return Number(stmt(sql).run(...params).changes);
}

/** 把 fn 里的所有读写放进一个事务。fn 抛错时全部撤销。 */
export function transaction<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    // 有些错误 SQLite 会自己撤销事务，这时再 ROLLBACK 会报错并盖住真正的原因。
    if (db.isTransaction) db.exec('ROLLBACK');
    throw err;
  }
}

// ---- 建表 / 升级结构 ----
function migrate(): void {
  const current = Number((one<{ user_version: number }>('PRAGMA user_version'))?.user_version ?? 0);
  for (let i = current; i < MIGRATIONS.length; i++) {
    transaction(() => {
      db.exec(MIGRATIONS[i]);
      db.exec(`PRAGMA user_version = ${i + 1}`);
    });
  }
}
migrate();

if (fs.existsSync(LEGACY_JSON) && !one('SELECT 1 FROM rooms LIMIT 1')) {
  const imported = transaction(() => {
    if (one('SELECT 1 FROM rooms LIMIT 1')) return false;
    importLegacyJson(db, LEGACY_JSON, now());
    return true;
  });
  if (imported) {
    // 立刻把导入的数据完整写进 trip.db，避免刚导入完就断电时丢失。
    db.exec('PRAGMA wal_checkpoint(FULL)');
    // db.json 原样保留：数据库里已经有房间，以后不会再导入它；万一退回旧版本代码，旧代码还能读到升级前的数据。
    console.log(`已把 ${LEGACY_JSON} 导入数据库。db.json 保留不动，新版本不会再读它。`);
  }
}

export interface RoomRow {
  id: string;
  version: number;
  ownerId: string | null;
  capacity: number;
  archivedAt: string | null;
}

export function room(roomId: string): RoomRow {
  const r = one<RoomRow>(`SELECT id, version, owner_id AS ownerId, capacity, archived_at AS archivedAt
    FROM rooms WHERE id = ?`, roomId);
  if (!r) throw new HttpError(404, 'not_found', '找不到这趟旅行');
  return r;
}

export function requireWritableRoom(roomId: string): void {
  if (room(roomId).archivedAt !== null) throw new HttpError(409, 'conflict', '这趟旅行已归档，只能查看');
}

// ---- 变化通知 ----
type Listener = (version: number) => void;
const listeners = new Map<string, Set<Listener>>();

export function onChange(roomId: string, fn: Listener): () => void {
  const roomListeners = listeners.get(roomId) ?? new Set<Listener>();
  roomListeners.add(fn);
  listeners.set(roomId, roomListeners);
  return () => {
    if (roomListeners.delete(fn) && roomListeners.size === 0) listeners.delete(roomId);
  };
}

/** 所有改动共享内容的写操作都经过这里：同一个事务里完成改动和房间版本号 +1，提交后通知在线的客户端。 */
export function commit<T>(roomId: string, mutate: () => T, { allowArchived = false } = {}): T {
  const { result, version } = transaction(() => {
    if (!allowArchived) requireWritableRoom(roomId);
    const result = mutate();
    run('UPDATE rooms SET version = version + 1 WHERE id = ?', roomId);
    return { result, version: room(roomId).version };
  });
  for (const fn of listeners.get(roomId) ?? []) fn(version);
  return result;
}
