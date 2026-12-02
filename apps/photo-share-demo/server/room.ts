// 房间、成员、房间设置与归档。
import { randomInt } from 'node:crypto';
import { one, all, run, commit, now, room, transaction } from './store.ts';
import { HttpError } from './http.ts';
import { text, int, checkId } from './input.ts';
import { isDateKey, MAX_DAYS } from '../shared/days.ts';
import { MIN_RATE_MICRO, MAX_RATE_MICRO, rateToMicro } from '../shared/money.ts';
import { LIMITS } from '../shared/limits.ts';
import type { Member, RoomSummary, TripInfo } from '../shared/types.ts';

const MAX_OWNED_ACTIVE_ROOMS = 3;

export function listMembers(roomId: string): Member[] {
  return all<Member>(`SELECT u.id, u.name, m.joined_at AS joinedAt
    FROM room_members m JOIN users u ON u.id = m.user_id
    WHERE m.room_id = ? ORDER BY m.joined_at, m.user_id`, roomId).map((m) => ({ ...m }));
}

export function memberIds(roomId: string): string[] {
  return listMembers(roomId).map((m) => m.id);
}

function memberCount(roomId: string): number {
  return one<{ n: number }>('SELECT count(*) AS n FROM room_members WHERE room_id = ?', roomId)!.n;
}

const ROOM_SUMMARIES = `SELECT r.id, r.name, r.destination, r.capacity, r.archived_at AS archivedAt,
  (SELECT count(*) FROM room_members AS members WHERE members.room_id = r.id) AS memberCount,
  CASE WHEN r.owner_id = membership.user_id THEN 'owner' ELSE 'member' END AS role
  FROM room_members AS membership JOIN rooms AS r ON r.id = membership.room_id
  WHERE membership.user_id = ?`;

export function listRooms(viewerId: string): RoomSummary[] {
  return all<RoomSummary>(`${ROOM_SUMMARIES} ORDER BY r.archived_at IS NOT NULL, coalesce(r.archived_at, r.created_at) DESC, r.id`, viewerId);
}

export function roomSummary(roomId: string, viewerId: string): RoomSummary | undefined {
  return one<RoomSummary>(`${ROOM_SUMMARIES} AND r.id = ?`, viewerId, roomId);
}

function requireCreationSlot(ownerId: string): void {
  const { n } = one<{ n: number }>('SELECT count(*) AS n FROM rooms WHERE owner_id = ? AND archived_at IS NULL', ownerId)!;
  if (n >= MAX_OWNED_ACTIVE_ROOMS) {
    throw new HttpError(409, 'conflict', '你已有 3 个进行中的自建旅行本，请先归档一个');
  }
}

export function createRoom(ownerId: string, body: Record<string, unknown>): RoomSummary {
  const id = checkId(body.id);
  const name = text(body.name, LIMITS.roomName, '旅行本名称', true);
  const capacity = int(body.capacity, 1, 4, '旅行人数（1–4 人）');
  return transaction(() => {
    const existing = one<{ ownerId: string | null }>('SELECT owner_id AS ownerId FROM rooms WHERE id = ?', id);
    if (existing) {
      if (existing.ownerId !== ownerId) throw new HttpError(409, 'conflict', 'ID 冲突');
      return roomSummary(id, ownerId)!;
    }
    requireCreationSlot(ownerId);
    let inviteCode = randomInt(100000, 1000000).toString();
    while (roomIdByInvite(inviteCode)) inviteCode = randomInt(100000, 1000000).toString();
    const at = now();
    run('INSERT INTO rooms (id, name, invite_code, created_at, owner_id, capacity) VALUES (?, ?, ?, ?, ?, ?)',
      id, name, inviteCode, at, ownerId, capacity);
    run('INSERT INTO room_members (room_id, user_id, joined_at) VALUES (?, ?, ?)', id, ownerId, at);
    return roomSummary(id, ownerId)!;
  });
}

export function roomIdByInvite(code: string): string | undefined {
  return one<{ id: string }>('SELECT id FROM rooms WHERE invite_code = ?', code)?.id;
}

/** 调用方在同一个写事务里检查并提交入房，注册时也在该事务里写入账号。 */
export function addMember(roomId: string, userId: string): void {
  const r = room(roomId);
  if (roomSummary(roomId, userId)) return;
  if (r.archivedAt !== null) throw new HttpError(409, 'conflict', '旅行本已归档，请联系房主恢复后再加入');
  if (memberCount(roomId) >= r.capacity) throw new HttpError(409, 'trip_full', '这个旅行本已满员');
  if (r.ownerId === null) {
    requireCreationSlot(userId);
    run('UPDATE rooms SET owner_id = ? WHERE id = ?', userId, roomId);
  }
  run('INSERT INTO room_members (room_id, user_id, joined_at) VALUES (?, ?, ?)', roomId, userId, now());
}

interface SettingsRow {
  id: string; name: string; destination: string; startDate: string | null; dayCount: number;
  rateMicro: number; settingsVersion: number; inviteCode: string;
  ownerId: string | null; capacity: number; archivedAt: string | null;
}

export function tripInfo(roomId: string, viewerId?: string): TripInfo {
  const r = one<SettingsRow>(`SELECT id, name, destination, start_date AS startDate, day_count AS dayCount,
    jpy_rate_micro AS rateMicro, settings_version AS settingsVersion, invite_code AS inviteCode,
    owner_id AS ownerId, capacity, archived_at AS archivedAt
    FROM rooms WHERE id = ?`, roomId)!;
  return {
    id: r.id, name: r.name, destination: r.destination, startDate: r.startDate, dayCount: r.dayCount,
    jpyRate: r.rateMicro / 1_000_000, settingsVersion: r.settingsVersion, capacity: r.capacity,
    ownerId: r.ownerId, archivedAt: r.archivedAt,
    inviteCode: r.ownerId === viewerId && r.archivedAt === null && memberCount(roomId) < r.capacity ? r.inviteCode : null,
  };
}

/** 行程或账目用到的最大天数。减少旅行天数时不能比它小，否则这些内容会看不到。 */
function maxUsedDay(roomId: string): number {
  return one<{ d: number | null }>(`SELECT max(d) AS d FROM (
    SELECT max(day) AS d FROM plan_items WHERE room_id = ? AND deleted = 0
    UNION ALL SELECT max(day) AS d FROM expenses WHERE room_id = ? AND deleted = 0)`, roomId, roomId)?.d ?? 0;
}

function requireOwner(roomId: string, viewerId: string) {
  const r = room(roomId);
  if (r.ownerId !== viewerId) throw new HttpError(403, 'forbidden', '这个操作需要房主来做');
  return r;
}

/** 改房间设置时带上客户端看到的 settingsVersion，避免覆盖其他设备的改动。 */
export function updateRoom(roomId: string, body: Record<string, unknown>, viewerId: string): TripInfo {
  requireOwner(roomId, viewerId);
  if ('capacity' in body) throw new HttpError(400, 'bad_request', '旅行人数上限在创建后固定');
  const name = text(body.name, LIMITS.roomName, '房间名', true);
  const destination = text(body.destination, LIMITS.destination, '目的地');
  let startDate: string | null = null;
  if (body.startDate !== null && body.startDate !== undefined && body.startDate !== '') {
    if (!isDateKey(body.startDate)) throw new HttpError(400, 'bad_request', '出发日期不对');
    startDate = body.startDate;
  }
  const dayCount = int(body.dayCount, 1, MAX_DAYS, `天数（1–${MAX_DAYS}）`);
  const rateMicro = typeof body.jpyRate === 'number' && Number.isFinite(body.jpyRate) ? rateToMicro(body.jpyRate) : NaN;
  if (!(rateMicro >= MIN_RATE_MICRO && rateMicro <= MAX_RATE_MICRO)) {
    throw new HttpError(400, 'bad_request', '汇率要在 0.001 到 1 之间（1 日元换多少元）');
  }
  commit(roomId, () => {
    const used = maxUsedDay(roomId);
    if (dayCount < used) {
      throw new HttpError(400, 'bad_request', `第 ${used} 天还有行程或账目。先把它们改到前面的日子，再减少天数`);
    }
    const changed = run(`UPDATE rooms SET name = ?, destination = ?, start_date = ?, day_count = ?, jpy_rate_micro = ?,
      settings_version = settings_version + 1 WHERE id = ? AND settings_version = ?`,
      name, destination, startDate, dayCount, rateMicro, roomId, typeof body.baseVersion === 'number' ? body.baseVersion : -1);
    if (changed === 0) throw new HttpError(409, 'conflict', '房间设置已更新，请重试', tripInfo(roomId, viewerId));
  });
  return tripInfo(roomId, viewerId);
}

export function archiveRoom(
  roomId: string, viewerId: string, body: Record<string, unknown>, hasUnsettled: () => boolean,
): RoomSummary {
  if (requireOwner(roomId, viewerId).archivedAt === null) {
    commit(roomId, () => {
      const current = room(roomId);
      if (current.archivedAt !== null) return;
      if (current.version !== body.baseVersion) {
        throw new HttpError(409, 'conflict', '旅行本刚有更新，请查看最新内容后再归档');
      }
      if (body.ackUnsettled !== true && hasUnsettled()) {
        throw new HttpError(409, 'conflict', '还有未结清的账目，请确认是否继续归档');
      }
      run('UPDATE rooms SET archived_at = ? WHERE id = ?', now(), roomId);
    }, { allowArchived: true });
  }
  return roomSummary(roomId, viewerId)!;
}

export function restoreRoom(roomId: string, viewerId: string): RoomSummary {
  if (requireOwner(roomId, viewerId).archivedAt !== null) {
    commit(roomId, () => {
      if (room(roomId).archivedAt === null) return;
      requireCreationSlot(viewerId);
      run('UPDATE rooms SET archived_at = NULL WHERE id = ?', roomId);
    }, { allowArchived: true });
  }
  return roomSummary(roomId, viewerId)!;
}
