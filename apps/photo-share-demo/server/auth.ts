// 账号会话与房间成员关系分别校验。一个账号可加入多个旅行本。
import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import { one, run, commit, randomId, now, transaction } from './store.ts';
import { HttpError, getCookie } from './http.ts';
import { addMember, roomIdByInvite, roomSummary } from './room.ts';
import { oneOf, text } from './input.ts';
import { LIMITS } from '../shared/limits.ts';
import type { Account, Member, RoomSummary } from '../shared/types.ts';

export const SESSION_COOKIE = 'sid';
export type CurrentUser = Member;

interface UserRow extends Account { pinSalt: string; pinHash: string }

function hashPin(pin: string, salt: string): string {
  return crypto.scryptSync(pin, salt, 32).toString('hex');
}

function pinMatches(user: UserRow, pin: string): boolean {
  const actual = Buffer.from(hashPin(pin, user.pinSalt), 'hex');
  const expected = Buffer.from(user.pinHash, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

interface Attempts { count: number; until: number }
const pinAttempts = new Map<string, Attempts>();
const codeAttempts = new Map<string, Attempts>();
const PIN_WINDOW = 5 * 60_000;
const CODE_WINDOW = 10 * 60_000;

function limitAttempts(attempts: Map<string, Attempts>, key: string, max: number, message: string): void {
  const state = attempts.get(key);
  if (!state) return;
  if (state.until <= Date.now()) attempts.delete(key);
  else if (state.count >= max) throw new HttpError(429, 'forbidden', message);
}

function failAttempt(attempts: Map<string, Attempts>, key: string, windowMs: number): void {
  const state = attempts.get(key);
  if (state) state.count += 1;
  else attempts.set(key, { count: 1, until: Date.now() + windowMs });
}

// 清除过期记录，也覆盖只出现过一次的尝试来源。
setInterval(() => {
  const time = Date.now();
  for (const attempts of [pinAttempts, codeAttempts]) {
    for (const [key, state] of attempts) {
      if (state.until <= time) attempts.delete(key);
    }
  }
}, PIN_WINDOW).unref();

function codeSource(req: IncomingMessage): string {
  const address = req.socket.remoteAddress ?? '';
  // 正式部署时只有同机 Caddy 能连接 127.0.0.1。直连服务时用连接地址。
  if (process.env.HOST === '127.0.0.1' && address === '127.0.0.1') {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string') {
      const client = forwarded.split(',')[0].trim();
      if (isIP(client)) return client;
    }
  }
  return address;
}

function verifyCode(req: IncomingMessage, input: unknown, access: 'beta' | 'room'): string | null {
  const code = text(input, 128, access === 'beta' ? '内测码' : '旅行本邀请码', true);
  const source = codeSource(req);
  limitAttempts(codeAttempts, source, 10, '邀请码错误次数太多，稍后再试');
  if (access === 'beta') {
    const configured = process.env.BETA_ACCESS_CODE?.trim();
    if (configured && configured === code) return null;
  } else {
    const roomId = roomIdByInvite(code);
    if (roomId) return roomId;
  }
  failAttempt(codeAttempts, source, CODE_WINDOW);
  throw new HttpError(403, 'forbidden', access === 'beta' ? '内测码不对' : '旅行本邀请码不对');
}

function credentials(input: Record<string, unknown>): { name: string; pin: string } {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const pin = typeof input.pin === 'string' ? input.pin : '';
  if (!name || name.length > LIMITS.userName) throw new HttpError(400, 'bad_request', `昵称 1–${LIMITS.userName} 个字`);
  if (!/^\d{4,8}$/.test(pin)) throw new HttpError(400, 'bad_request', 'PIN 是 4–8 位数字');
  return { name, pin };
}

export function login(input: Record<string, unknown>): { token: string; account: Account } {
  const { name, pin } = credentials(input);
  limitAttempts(pinAttempts, name, 5, '错误次数太多，稍后再试');
  const existing = one<UserRow>('SELECT id, name, pin_salt AS pinSalt, pin_hash AS pinHash FROM users WHERE name = ?', name);
  if (!existing || !pinMatches(existing, pin)) {
    failAttempt(pinAttempts, name, PIN_WINDOW);
    throw new HttpError(401, 'unauthorized', '昵称或 PIN 不对');
  }
  pinAttempts.delete(name);
  return { token: createSession(existing.id), account: { id: existing.id, name: existing.name } };
}

export function register(req: IncomingMessage, input: Record<string, unknown>): {
  token: string; account: Account; roomId: string | null;
} {
  const { name, pin } = credentials(input);
  const access = oneOf(input.access, ['beta', 'room'] as const, '注册方式');
  const roomId = verifyCode(req, input.code, access);
  const account: Account = { id: randomId(8), name };
  const salt = randomId(16);
  const hash = hashPin(pin, salt);
  const create = () => {
    if (one('SELECT 1 FROM users WHERE name = ?', name)) {
      throw new HttpError(409, 'conflict', '此昵称已有账号，请登录或换一个昵称');
    }
    run('INSERT INTO users (id, name, pin_salt, pin_hash, created_at) VALUES (?, ?, ?, ?, ?)',
      account.id, name, salt, hash, now());
    if (roomId) addMember(roomId, account.id);
    return { token: createSession(account.id), account, roomId };
  };
  return roomId ? commit(roomId, create, { allowArchived: true }) : transaction(create);
}

export function joinRoom(req: IncomingMessage, account: Account, code: unknown): RoomSummary {
  const roomId = verifyCode(req, code, 'room')!;
  const existing = roomSummary(roomId, account.id);
  if (existing) return existing;
  commit(roomId, () => addMember(roomId, account.id), { allowArchived: true });
  return roomSummary(roomId, account.id)!;
}

/** 改 PIN：验证旧 PIN，已登录的设备继续使用原会话。 */
export function changePin(me: Account, input: Record<string, unknown>): void {
  const current = typeof input.currentPin === 'string' ? input.currentPin : '';
  const next = typeof input.newPin === 'string' ? input.newPin : '';
  if (!/^\d{4,8}$/.test(next)) throw new HttpError(400, 'bad_request', '新 PIN 是 4–8 位数字');
  limitAttempts(pinAttempts, me.name, 5, '错误次数太多，稍后再试');
  const user = one<UserRow>('SELECT id, name, pin_salt AS pinSalt, pin_hash AS pinHash FROM users WHERE id = ?', me.id)!;
  if (!pinMatches(user, current)) {
    failAttempt(pinAttempts, me.name, PIN_WINDOW);
    // 用 403 不用 401：登录会话仍然有效。
    throw new HttpError(403, 'forbidden', '现在的 PIN 不对');
  }
  pinAttempts.delete(me.name);
  const salt = randomId(16);
  run('UPDATE users SET pin_salt = ?, pin_hash = ? WHERE id = ?', salt, hashPin(next, salt), me.id);
}

function createSession(userId: string): string {
  const token = randomId(32);
  run('INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)', token, userId, now());
  return token;
}

export function logout(req: IncomingMessage): void {
  const token = getCookie(req, SESSION_COOKIE);
  if (token) run('DELETE FROM sessions WHERE token = ?', token);
}

export function requireAccount(req: IncomingMessage): Account {
  const token = getCookie(req, SESSION_COOKIE);
  const account = token ? one<Account>(`SELECT u.id, u.name FROM sessions AS s
    JOIN users AS u ON u.id = s.user_id WHERE s.token = ?`, token) : undefined;
  if (!account) throw new HttpError(401, 'unauthorized', '请先登录');
  return account;
}

export function requireMember(req: IncomingMessage, roomId: string): CurrentUser {
  const account = requireAccount(req);
  const membership = one<{ joinedAt: string }>(`SELECT joined_at AS joinedAt FROM room_members
    WHERE room_id = ? AND user_id = ?`, roomId, account.id);
  if (!membership) throw new HttpError(404, 'not_found', '找不到旅行本');
  return { ...account, joinedAt: membership.joinedAt };
}
