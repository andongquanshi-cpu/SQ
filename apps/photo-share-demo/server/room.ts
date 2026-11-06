// 房间设置和成员：房间名、目的地、出发日期、天数、默认汇率。
import { one, all, run, commit, ROOM_ID } from './store.ts';
import { HttpError } from './http.ts';
import { text, int } from './input.ts';
import { isDateKey, MAX_DAYS } from '../shared/days.ts';
import { MIN_RATE_MICRO, MAX_RATE_MICRO, rateToMicro } from '../shared/money.ts';
import type { Member, TripInfo } from '../shared/types.ts';

export const MAX_MEMBERS = 2;

export function listMembers(): Member[] {
  return all<Member>(`SELECT u.id, u.name, m.joined_at AS joinedAt
    FROM room_members m JOIN users u ON u.id = m.user_id
    WHERE m.room_id = ? ORDER BY m.joined_at`, ROOM_ID).map((m) => ({ ...m }));
}

export function memberIds(): string[] {
  return listMembers().map((m) => m.id);
}

interface SettingsRow {
  id: string; name: string; destination: string; startDate: string | null; dayCount: number;
  rateMicro: number; settingsVersion: number; inviteCode: string;
}

export function tripInfo(): TripInfo {
  const r = one<SettingsRow>(`SELECT id, name, destination, start_date AS startDate, day_count AS dayCount,
    jpy_rate_micro AS rateMicro, settings_version AS settingsVersion, invite_code AS inviteCode
    FROM rooms WHERE id = ?`, ROOM_ID)!;
  return {
    id: r.id, name: r.name, destination: r.destination, startDate: r.startDate, dayCount: r.dayCount,
    jpyRate: r.rateMicro / 1_000_000, settingsVersion: r.settingsVersion,
    // 满员后不再给出邀请码，公网上就没有可以猜的入口。
    inviteCode: memberIds().length >= MAX_MEMBERS ? null : r.inviteCode,
  };
}

/** 行程或账目用到的最大天数。减少旅行天数时不能比它小，否则这些内容会看不到。 */
function maxUsedDay(): number {
  return one<{ d: number | null }>(`SELECT max(d) AS d FROM (
    SELECT max(day) AS d FROM plan_items WHERE room_id = ? AND deleted = 0
    UNION ALL SELECT max(day) AS d FROM expenses WHERE room_id = ? AND deleted = 0)`, ROOM_ID, ROOM_ID)?.d ?? 0;
}

/** 改房间设置。带上客户端看到的 settingsVersion，对方刚改过就拒绝并返回现在的设置。 */
export function updateRoom(body: Record<string, unknown>): TripInfo {
  const name = text(body.name, 30, '房间名', true);
  const destination = text(body.destination, 40, '目的地');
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
  const used = maxUsedDay();
  if (dayCount < used) {
    throw new HttpError(400, 'bad_request', `第 ${used} 天还有行程或账目。先把它们改到前面的日子，再减少天数`);
  }
  commit(() => {
    const changed = run(`UPDATE rooms SET name = ?, destination = ?, start_date = ?, day_count = ?, jpy_rate_micro = ?,
      settings_version = settings_version + 1 WHERE id = ? AND settings_version = ?`,
      name, destination, startDate, dayCount, rateMicro, ROOM_ID, typeof body.baseVersion === 'number' ? body.baseVersion : -1);
    if (changed === 0) throw new HttpError(409, 'conflict', '对方刚改过房间设置', tripInfo());
  });
  return tripInfo();
}
