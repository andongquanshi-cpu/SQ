// 账号：昵称 + PIN。第一次用邀请码加入房间，之后用昵称 + PIN 登录。
// 账号（users）是全局的，房间成员关系单独存在 room_members，为以后一个人有多个房间做准备。
import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { one, run, commit, randomId, now, room, ROOM_ID } from './store.ts';
import { HttpError, getCookie } from './http.ts';
import { MAX_MEMBERS } from './room.ts';

export const SESSION_COOKIE = 'sid';

/** 已登录的用户。只在服务端使用，不含 PIN。 */
export interface CurrentUser { id: string; name: string; joinedAt: string }

interface UserRow { id: string; name: string; pinSalt: string; pinHash: string }

function hashPin(pin: string, salt: string): string {
  return crypto.scryptSync(pin, salt, 32).toString('hex');
}

function pinMatches(user: UserRow, pin: string): boolean {
  const a = Buffer.from(hashPin(pin, user.pinSalt), 'hex');
  const b = Buffer.from(user.pinHash, 'hex');
  return crypto.timingSafeEqual(a, b);
}

export function memberCount(): number {
  return one<{ n: number }>('SELECT count(*) AS n FROM room_members WHERE room_id = ?', ROOM_ID)!.n;
}

function currentUser(userId: string): CurrentUser | undefined {
  return one<CurrentUser>(`SELECT u.id, u.name, m.joined_at AS joinedAt
    FROM users u JOIN room_members m ON m.user_id = u.id
    WHERE u.id = ? AND m.room_id = ?`, userId, ROOM_ID);
}

// 简单防暴力猜 PIN：同一昵称连续错 5 次锁 5 分钟（只存在内存里）。
const failures = new Map<string, { count: number; until: number }>();

// 邀请码只有 6 位数字：所有人共用一个计数，连续错 10 次就暂停加入 10 分钟，防止在公网上被穷举。
const INVITE_MAX_FAILURES = 10;
let inviteFailures = 0;
let inviteLockedUntil = 0;

export function joinOrLogin(input: { name?: unknown; pin?: unknown; inviteCode?: unknown }): { token: string; user: CurrentUser } {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const pin = typeof input.pin === 'string' ? input.pin : '';
  if (!name || name.length > 20) throw new HttpError(400, 'bad_request', '昵称 1–20 个字');
  if (!/^\d{4,8}$/.test(pin)) throw new HttpError(400, 'bad_request', 'PIN 是 4–8 位数字');

  const lock = failures.get(name);
  if (lock && lock.until > Date.now()) throw new HttpError(429, 'forbidden', '错误次数太多，5 分钟后再试');

  const existing = one<UserRow>('SELECT id, name, pin_salt AS pinSalt, pin_hash AS pinHash FROM users WHERE name = ?', name);
  if (existing) {
    if (!pinMatches(existing, pin)) {
      const count = (lock?.count ?? 0) + 1;
      failures.set(name, { count, until: count >= 5 ? Date.now() + 5 * 60_000 : 0 });
      throw new HttpError(401, 'unauthorized', '昵称或 PIN 不对');
    }
    failures.delete(name);
    const user = currentUser(existing.id);
    if (user) return { token: createSession(user.id), user };
    // 账号存在但还不在这个房间：和新用户一样走下面的邀请码流程。
  }

  // 满员后直接拒绝，不再校验邀请码，公网上就没有可猜的入口了。
  if (memberCount() >= MAX_MEMBERS) throw new HttpError(403, 'trip_full', '这个房间已经有两位成员');
  if (Date.now() < inviteLockedUntil) throw new HttpError(429, 'forbidden', '邀请码错误次数太多，10 分钟后再试');
  if (input.inviteCode !== room().inviteCode) {
    inviteFailures += 1;
    if (inviteFailures >= INVITE_MAX_FAILURES) {
      inviteLockedUntil = Date.now() + 10 * 60_000;
      inviteFailures = 0;
    }
    throw new HttpError(403, 'forbidden', '邀请码不对');
  }
  inviteFailures = 0;

  const userId = commit(() => {
    // 两个人同时用邀请码加入时，在事务里再查一次人数，保证不会超过两人。
    if (memberCount() >= MAX_MEMBERS) throw new HttpError(403, 'trip_full', '这个房间已经有两位成员');
    const t = now();
    let id = existing?.id;
    if (!id) {
      id = randomId(8);
      const salt = randomId(16);
      run('INSERT INTO users (id, name, pin_salt, pin_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, name, salt, hashPin(pin, salt), t);
    }
    run('INSERT INTO room_members (room_id, user_id, joined_at) VALUES (?, ?, ?)', ROOM_ID, id, t);
    return id;
  });
  return { token: createSession(userId), user: currentUser(userId)! };
}

/** 改 PIN：要先输对现在的 PIN，连续输错 5 次同样锁 5 分钟。已经登录的设备都不会被退出。 */
export function changePin(me: CurrentUser, input: { currentPin?: unknown; newPin?: unknown }): void {
  const current = typeof input.currentPin === 'string' ? input.currentPin : '';
  const next = typeof input.newPin === 'string' ? input.newPin : '';
  if (!/^\d{4,8}$/.test(next)) throw new HttpError(400, 'bad_request', '新 PIN 是 4–8 位数字');
  const lock = failures.get(me.name);
  if (lock && lock.until > Date.now()) throw new HttpError(429, 'forbidden', '错误次数太多，5 分钟后再试');
  const user = one<UserRow>('SELECT id, name, pin_salt AS pinSalt, pin_hash AS pinHash FROM users WHERE id = ?', me.id)!;
  if (!pinMatches(user, current)) {
    const count = (lock?.count ?? 0) + 1;
    failures.set(me.name, { count, until: count >= 5 ? Date.now() + 5 * 60_000 : 0 });
    // 用 403 不用 401：前端收到 401 会当作登录失效，把人踢回登录页。
    throw new HttpError(403, 'forbidden', '现在的 PIN 不对');
  }
  failures.delete(me.name);
  const salt = randomId(16);
  run('UPDATE users SET pin_salt = ?, pin_hash = ? WHERE id = ?', salt, hashPin(next, salt), me.id);
}

/** 登录会话不算共享内容变化，不改房间版本号，也不通知客户端。 */
function createSession(userId: string): string {
  const token = randomId(32);
  run('INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)', token, userId, now());
  return token;
}

export function logout(req: IncomingMessage): void {
  const token = getCookie(req, SESSION_COOKIE);
  if (token) run('DELETE FROM sessions WHERE token = ?', token);
}

/** 每个业务接口都先调用它：没登录或已不是房间成员就拒绝。 */
export function requireMember(req: IncomingMessage): CurrentUser {
  const token = getCookie(req, SESSION_COOKIE);
  const session = token ? one<{ userId: string }>('SELECT user_id AS userId FROM sessions WHERE token = ?', token) : undefined;
  const user = session ? currentUser(session.userId) : undefined;
  if (!user) throw new HttpError(401, 'unauthorized', '请先登录');
  return user;
}
