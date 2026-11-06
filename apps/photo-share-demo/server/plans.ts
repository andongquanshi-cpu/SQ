// 行程：按天排的条目。两个人都能新建、修改和删除。
// 修改时带上客户端看到的版本号：对方刚改过就拒绝，并把现在的内容返回给客户端，不会悄悄覆盖。
import { one, all, run, commit, now, ROOM_ID } from './store.ts';
import { HttpError } from './http.ts';
import { checkId, text, int, oneOf, obj } from './input.ts';
import { tripInfo } from './room.ts';
import type { CurrentUser } from './auth.ts';
import type { PlanInput, PlanItem, PlanStatus } from '../shared/types.ts';

const STATUSES: readonly PlanStatus[] = ['plan', 'done', 'cancel'];
const COLS = `id, day, time, title, place, note, status, version, created_by AS createdBy, updated_by AS updatedBy,
  created_at AS createdAt, updated_at AS updatedAt`;

export function listPlans(): PlanItem[] {
  return all<PlanItem>(`SELECT ${COLS} FROM plan_items WHERE room_id = ? AND deleted = 0 ORDER BY day, time, created_at`, ROOM_ID);
}

/** 本房间里的这条行程，包括已删除的。 */
function find(id: string): { item: PlanItem; deleted: boolean } | undefined {
  const row = one<PlanItem & { deleted: number }>(`SELECT ${COLS}, deleted FROM plan_items WHERE id = ? AND room_id = ?`, id, ROOM_ID);
  if (!row) return undefined;
  const { deleted, ...item } = row;
  return { item, deleted: deleted === 1 };
}

function live(id: string): PlanItem {
  const found = find(id);
  if (!found || found.deleted) throw new HttpError(404, 'not_found', '这条行程不存在，可能已经被删掉了');
  return found.item;
}

function readInput(body: Record<string, unknown>): PlanInput {
  const time = body.time ?? '';
  if (typeof time !== 'string' || (time !== '' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) {
    throw new HttpError(400, 'bad_request', '时间格式不对');
  }
  return {
    day: int(body.day, 0, tripInfo().dayCount, '日期'),
    time,
    title: text(body.title, 40, '标题', true),
    place: text(body.place, 60, '地点'),
    note: text(body.note, 500, '备注'),
    status: body.status === undefined ? 'plan' : oneOf(body.status, STATUSES, '状态'),
  };
}

function sameContent(a: PlanInput, b: PlanItem): boolean {
  return a.day === b.day && a.time === b.time && a.title === b.title && a.place === b.place && a.note === b.note && a.status === b.status;
}

export function createPlan(me: CurrentUser, raw: unknown): PlanItem {
  const body = obj(raw);
  const id = checkId(body.id);
  const existing = find(id);
  if (existing) {
    // 同一次新建的重试：直接返回已经存好的那条。
    if (existing.item.createdBy !== me.id) throw new HttpError(409, 'conflict', 'ID 冲突');
    if (existing.deleted) throw new HttpError(404, 'not_found', '这条行程已经被删掉了');
    return existing.item;
  }
  const p = readInput(body);
  const t = now();
  commit(() => run(`INSERT INTO plan_items (id, room_id, day, time, title, place, note, status, created_by, updated_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, ROOM_ID, p.day, p.time, p.title, p.place, p.note, p.status, me.id, me.id, t, t));
  return live(id);
}

export function updatePlan(me: CurrentUser, id: string, raw: unknown): PlanItem {
  const body = obj(raw);
  const cur = live(checkId(id));
  const p = readInput(body);
  if (sameContent(p, cur)) return cur; // 重复提交，或者什么都没改
  const base = typeof body.baseVersion === 'number' ? body.baseVersion : -1;
  commit(() => {
    const changed = run(`UPDATE plan_items SET day = ?, time = ?, title = ?, place = ?, note = ?, status = ?,
      version = version + 1, updated_by = ?, updated_at = ? WHERE id = ? AND room_id = ? AND deleted = 0 AND version = ?`,
      p.day, p.time, p.title, p.place, p.note, p.status, me.id, now(), id, ROOM_ID, base);
    if (changed === 0) throw new HttpError(409, 'conflict', '对方刚改过这条行程', live(id));
  });
  return live(id);
}

export function deletePlan(me: CurrentUser, id: string): void {
  const found = find(checkId(id));
  if (!found || found.deleted) return; // 已经删过，重复请求也算成功
  commit(() => run('UPDATE plan_items SET deleted = 1, updated_by = ?, updated_at = ? WHERE id = ?', me.id, now(), id));
}
