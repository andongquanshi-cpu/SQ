// 页面上用到的派生数据：第几天怎么显示、现在处在旅行的哪个阶段、照片按天分组、成员名字。
import { addDays, daysBetween, localDateKey, monthDay, weekday } from '../shared/days.ts';
import type { Member, Photo, PlanItem, TripInfo, TripSnapshot } from '../shared/types.ts';

/** 首页和房间信息共用同一判断。邀请码只取服务端给当前用户的值。 */
export function invitationFor({ trip, members, me }: TripSnapshot, synced: boolean) {
  const remaining = trip.capacity - members.length;
  if (trip.archivedAt) return { kind: 'notice', message: '旅行已归档，暂停邀请。' } as const;
  if (trip.capacity === 1) return { kind: 'notice', message: '单人旅行，无法邀请。' } as const;
  if (!synced) return { kind: 'notice', message: '等待同步，连接恢复后再查看邀请状态。' } as const;
  if (remaining <= 0) return { kind: 'notice', message: '已满员' } as const;
  if (trip.ownerId !== me.id) {
    const owner = members.find(member => member.id === trip.ownerId);
    const contact = owner ? `房主「${owner.name}」` : '房主';
    return { kind: 'notice', message: `邀请码仅${contact}可见。` } as const;
  }
  if (!trip.inviteCode) return { kind: 'notice', message: '暂时无法获取邀请码，请稍后重试。' } as const;
  return { kind: 'code', code: trip.inviteCode, remaining } as const;
}

/** 日期条上的大字："出发前" / "第 2 天" / "1月17日"。 */
export function dayName(trip: TripInfo, day: number): string {
  if (day === 0) return '出发前';
  return trip.startDate ? monthDay(addDays(trip.startDate, day - 1)) : `第 ${day} 天`;
}

/** 日期条上的小字：设了出发日期时是星期几。 */
export function daySub(trip: TripInfo, day: number): string {
  return day > 0 && trip.startDate ? weekday(addDays(trip.startDate, day - 1)) : '';
}

/** 完整写法："第 2 天 · 1月17日 周日"。 */
export function dayFull(trip: TripInfo, day: number): string {
  if (day === 0) return '出发前';
  if (!trip.startDate) return `第 ${day} 天`;
  const key = addDays(trip.startDate, day - 1);
  return `第 ${day} 天 · ${monthDay(key)} ${weekday(key)}`;
}

/** 能选的日子：出发前、第 1 天……最后一天。 */
export function allDays(trip: TripInfo): number[] {
  return Array.from({ length: trip.dayCount + 1 }, (_, i) => i);
}

export type Phase =
  | { kind: 'noDate' }
  | { kind: 'before'; daysLeft: number }
  | { kind: 'during'; day: number }
  | { kind: 'after' };

/** 按手机当地日期算：还没定日期、出发前、旅行中第几天、已经结束。 */
export function phaseOf(trip: TripInfo, today = localDateKey()): Phase {
  if (!trip.startDate) return { kind: 'noDate' };
  const n = daysBetween(trip.startDate, today) + 1;
  if (n < 1) return { kind: 'before', daysLeft: 1 - n };
  if (n <= trip.dayCount) return { kind: 'during', day: n };
  return { kind: 'after' };
}

/** 新建行程默认放在哪天：旅行中是今天，其他时候是第 1 天。 */
export function defaultPlanDay(trip: TripInfo): number {
  const p = phaseOf(trip);
  return p.kind === 'during' ? p.day : 1;
}

/** 新记一笔默认放在哪天：旅行中是今天，结束后是最后一天，其他时候是"出发前"。 */
export function defaultExpenseDay(trip: TripInfo): number {
  const p = phaseOf(trip);
  return p.kind === 'during' ? p.day : p.kind === 'after' ? trip.dayCount : 0;
}

/** 时间待定的排在最前面，其余按时间，同一时间按创建先后。 */
export function sortPlans(items: PlanItem[]): PlanItem[] {
  return [...items].sort((a, b) => {
    if (!a.time !== !b.time) return a.time ? 1 : -1;
    return a.time.localeCompare(b.time) || a.createdAt.localeCompare(b.createdAt);
  });
}

export function nameOf(snap: TripSnapshot, id: string | null): string {
  return snap.members.find((m) => m.id === id)?.name ?? '已退出成员';
}

/** 对自己显示"我"，对另一个人显示名字。 */
export function who(snap: TripSnapshot, id: string): string {
  return id === snap.me.id ? '我' : nameOf(snap, id);
}

/** 房间里的另一个人；对方还没加入时是 undefined。 */
export function partner(snap: TripSnapshot): Member | undefined {
  return snap.members.find((m) => m.id !== snap.me.id);
}

export function initial(name: string): string {
  return Array.from(name.trim())[0]?.toUpperCase() ?? '?';
}

// ---- 照片按天分组 ----
export interface PhotoGroup { key: string; title: string; sub: string; photos: Photo[] }

/** 照片算哪一天：有拍摄时间用拍摄日期；更早上传、没记拍摄时间的照片用上传那天。 */
export function photoDate(p: Photo): string {
  return p.takenAt ? p.takenAt.slice(0, 10) : localDateKey(new Date(p.createdAt));
}

/** 这个日期是旅行的第几天；不在旅行日期里，或者还没设出发日期，返回 null。 */
export function tripDayOf(trip: TripInfo, dateKey: string): number | null {
  if (!trip.startDate) return null;
  const n = daysBetween(trip.startDate, dateKey) + 1;
  return n >= 1 && n <= trip.dayCount ? n : null;
}

/** 按日期从早到晚分组。旅行里的日子标"第 N 天"，其他日子标日期。 */
export function groupPhotos(trip: TripInfo, photos: Photo[]): PhotoGroup[] {
  const byDate = new Map<string, Photo[]>();
  for (const p of photos) {
    const key = photoDate(p);
    const group = byDate.get(key);
    if (group) group.push(p);
    else byDate.set(key, [p]);
  }
  const thisYear = localDateKey().slice(0, 4);
  return [...byDate.keys()].sort().map((key) => {
    const list = byDate.get(key)!.sort((a, b) => (a.takenAt ?? a.createdAt).localeCompare(b.takenAt ?? b.createdAt));
    const date = key.slice(0, 4) === thisYear ? monthDay(key) : `${key.slice(0, 4)}年${monthDay(key)}`;
    const day = tripDayOf(trip, key);
    return day
      ? { key, title: `第 ${day} 天`, sub: `${date} ${weekday(key)}`, photos: list }
      : { key, title: date, sub: weekday(key), photos: list };
  });
}
