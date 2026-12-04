// 照片、备注、地点、标签的业务规则。
// ID 由客户端生成：同一次提交重试时 ID 不变，服务端据此去重，不会多出一张照片或一条备注。
import fs from 'node:fs';
import path from 'node:path';
import { one, all, run, commit, now, room, randomId, PHOTO_DIR } from './store.ts';
import { HttpError } from './http.ts';
import { checkId } from './input.ts';
import { rotatedPhoto } from './thumbnails.ts';
import { tripInfo, listMembers } from './room.ts';
import { listPlans } from './plans.ts';
import { listExpenses, listRepayments } from './expenses.ts';
import { computeLedger, suggestRepayments } from '../shared/money.ts';
import { LIMITS } from '../shared/limits.ts';
import type { CurrentUser } from './auth.ts';
import type { Note, Photo, Tag, TripSnapshot } from '../shared/types.ts';

export { checkId };

// ---- 从数据库读出来，转成前端用的结构（shared/types.ts）----
const PHOTO_COLS = `id, uploader_id AS uploaderId, created_at AS createdAt, taken_at AS takenAt, width, height, rotation, location,
  location_version AS locationVersion, location_updated_by AS locationUpdatedBy, deleted`;
type PhotoRow = Omit<Photo, 'tags' | 'deleted'> & { deleted: number };

const NOTE_COLS = `n.id, n.photo_id AS photoId, n.author_id AS authorId, n.text,
  n.created_at AS createdAt, n.updated_at AS updatedAt, n.deleted`;
type NoteRow = Omit<Note, 'deleted'> & { deleted: number };

function tagsOf(photoId: string): Tag[] {
  return all<Tag>('SELECT text, added_by AS addedBy, added_at AS addedAt FROM photo_tags WHERE photo_id = ? ORDER BY added_at, text', photoId);
}

function toPhoto(row: PhotoRow, tags: Tag[]): Photo {
  return { ...row, tags, deleted: row.deleted === 1 };
}

function toNote(row: NoteRow): Note {
  return { ...row, deleted: row.deleted === 1 };
}

/** 任何状态的照片（包括已删除的），只在本房间里找。 */
function anyPhoto(roomId: string, id: string): Photo | undefined {
  const row = one<PhotoRow>(`SELECT ${PHOTO_COLS} FROM photos WHERE id = ? AND room_id = ?`, id, roomId);
  return row && toPhoto(row, tagsOf(id));
}

function findPhoto(roomId: string, id: string): Photo {
  const photo = anyPhoto(roomId, id);
  if (!photo || photo.deleted) throw new HttpError(404, 'not_found', '照片不存在或已删除');
  return photo;
}

export function snapshot(roomId: string, me: CurrentUser): TripSnapshot {
  const members = listMembers(roomId);

  // 标签一次查出来再按照片分组，不必每张照片查一次。
  const tags = new Map<string, Tag[]>();
  for (const t of all<Tag & { photoId: string }>(`SELECT t.photo_id AS photoId, t.text, t.added_by AS addedBy, t.added_at AS addedAt
    FROM photo_tags t JOIN photos p ON p.id = t.photo_id
    WHERE p.room_id = ? AND p.deleted = 0 ORDER BY t.added_at, t.text`, roomId)) {
    const { photoId, ...tag } = t;
    tags.set(photoId, [...(tags.get(photoId) ?? []), tag]);
  }
  const photos = all<PhotoRow>(`SELECT ${PHOTO_COLS} FROM photos WHERE room_id = ? AND deleted = 0 ORDER BY created_at`, roomId)
    .map((row) => toPhoto(row, tags.get(row.id) ?? []));

  const notes = all<NoteRow>(`SELECT ${NOTE_COLS} FROM photo_notes n JOIN photos p ON p.id = n.photo_id
    WHERE p.room_id = ? AND n.deleted = 0 ORDER BY n.created_at`, roomId).map(toNote);

  const expenses = listExpenses(roomId);
  // 先全房轧差再筛选双方，否则同一笔还款会在不同成员的页面上得出不同的建议。
  const allPayments = listRepayments(roomId);
  const ids = members.map(m => m.id);
  const ledger = computeLedger(expenses, allPayments, ids);
  const mine = (payment: { fromId: string; toId: string }) => payment.fromId === me.id || payment.toId === me.id;
  const suggestions = suggestRepayments(ledger.balances, ids).filter(mine);
  const trip = tripInfo(roomId, me.id);
  // 房主归档前需要核对整个旅行本的未结余额。
  if (trip.ownerId !== me.id) ledger.balances = { [me.id]: ledger.balances[me.id] };
  return {
    trip, me, members, photos, notes, plans: listPlans(roomId), expenses,
    repayments: allPayments.filter(mine), suggestions, ledger,
    version: room(roomId).version,
  };
}

export function photoFilePath(id: string): string {
  return path.join(PHOTO_DIR, `${checkId(id)}.jpg`);
}

/** 读照片文件前调用：只有本房间、没删除的照片才能读。 */
export function requireReadablePhoto(roomId: string, id: string): { file: string; rotation: number } {
  const file = photoFilePath(id);
  const row = one<{ rotation: number }>('SELECT rotation FROM photos WHERE id = ? AND room_id = ? AND deleted = 0', id, roomId);
  if (!row) throw new HttpError(404, 'not_found', '照片不存在或已删除');
  return { file, rotation: row.rotation };
}

/** 客户端已经把照片（包括 iPhone 的 HEIC）转成方向正确的 JPEG，这里只校验并保存。 */
export function savePhoto(roomId: string, me: CurrentUser, id: string, body: Buffer, width: number, height: number, takenAt: string | null): Photo {
  checkId(id);
  // 拍摄时间是手机当地时间，前端从照片的 EXIF 里读；格式不对就当作没有。
  const taken = takenAt && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(takenAt) ? takenAt : null;
  const existing = one<{ uploaderId: string; roomId: string }>('SELECT uploader_id AS uploaderId, room_id AS roomId FROM photos WHERE id = ?', id);
  if (existing) {
    if (existing.uploaderId !== me.id || existing.roomId !== roomId) throw new HttpError(409, 'conflict', 'ID 冲突');
    return anyPhoto(roomId, id)!; // 重复提交：直接返回已保存的结果
  }
  const isJpeg = body.length > 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff;
  if (!isJpeg) throw new HttpError(400, 'bad_request', '只接受 JPEG');
  if (!(width > 0 && height > 0 && width <= 10000 && height <= 10000)) throw new HttpError(400, 'bad_request', '尺寸不对');

  // commit 先在事务内检查归档状态。文件写好后才提交记录，读者不会看到缺少文件的照片。
  commit(roomId, () => {
    run(`INSERT INTO photos (id, room_id, uploader_id, created_at, taken_at, width, height)
      VALUES (?, ?, ?, ?, ?, ?, ?)`, id, roomId, me.id, now(), taken, Math.round(width), Math.round(height));
    const file = photoFilePath(id);
    const staged = `${file}.${randomId(6)}.tmp`;
    try {
      fs.writeFileSync(staged, body);
      fs.renameSync(staged, file);
    } catch (error) {
      fs.rmSync(staged, { force: true });
      throw error;
    }
  });
  return anyPhoto(roomId, id)!;
}

/** 先生成可用的展示图再提交。等待编码期间可能有另一台设备改动或归档。 */
export async function rotatePhoto(roomId: string, me: CurrentUser, id: string, rotation: unknown = 0): Promise<Photo> {
  if (typeof rotation !== 'number' || ![0, 90, 180, 270].includes(rotation)) {
    throw new HttpError(400, 'bad_request', '照片角度不正确');
  }
  const checkCurrent = () => {
    const photo = findPhoto(roomId, id);
    if (photo.uploaderId !== me.id) throw new HttpError(403, 'forbidden', '只有上传者能旋转照片');
    if (photo.rotation !== rotation) throw new HttpError(409, 'conflict', '照片方向已改变，请刷新后重试');
  };
  checkCurrent();
  const next = (rotation + 90) % 360;
  await rotatedPhoto(photoFilePath(id), next);
  return commit(roomId, () => {
    checkCurrent();
    run('UPDATE photos SET rotation = ?, width = height, height = width WHERE id = ? AND room_id = ?', next, id, roomId);
    return findPhoto(roomId, id);
  });
}

/** 照片删除只允许上传者，采用可恢复标记（文件保留）。 */
export function deletePhoto(roomId: string, me: CurrentUser, id: string): void {
  const photo = findPhoto(roomId, id);
  if (photo.uploaderId !== me.id) throw new HttpError(403, 'forbidden', '只有上传者能删除这张照片');
  commit(roomId, () => run('UPDATE photos SET deleted = 1 WHERE id = ? AND room_id = ?', id, roomId));
}

function cleanText(v: unknown, max: number, label: string): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length > max) throw new HttpError(400, 'bad_request', `${label}最多 ${max} 个字`);
  return s;
}

function noteById(roomId: string, noteId: string): Note | undefined {
  const row = one<NoteRow>(`SELECT ${NOTE_COLS} FROM photo_notes n JOIN photos p ON p.id = n.photo_id
    WHERE n.id = ? AND p.room_id = ?`, noteId, roomId);
  return row && toNote(row);
}

/** 备注按作者分条追加；同一个 noteId 重复提交只算一次。 */
export function addNote(roomId: string, me: CurrentUser, photoId: string, noteId: string, text: unknown): Note {
  findPhoto(roomId, photoId);
  checkId(noteId);
  const existing = one<{ authorId: string; photoId: string }>('SELECT author_id AS authorId, photo_id AS photoId FROM photo_notes WHERE id = ?', noteId);
  if (existing) {
    if (existing.authorId !== me.id || existing.photoId !== photoId) throw new HttpError(409, 'conflict', 'ID 冲突');
    return noteById(roomId, noteId)!;
  }
  const body = cleanText(text, LIMITS.photoNote, '备注');
  if (!body) throw new HttpError(400, 'bad_request', '备注不能为空');
  const t = now();
  commit(roomId, () => run(`INSERT INTO photo_notes (id, photo_id, author_id, text, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)`, noteId, photoId, me.id, body, t, t));
  return noteById(roomId, noteId)!;
}

/** 只能删自己的备注。 */
export function deleteNote(roomId: string, me: CurrentUser, noteId: string): void {
  const note = noteById(roomId, noteId);
  if (!note || note.deleted) return; // 已经删过，重复请求视为成功
  if (note.authorId !== me.id) throw new HttpError(403, 'forbidden', '只能删除自己的备注');
  commit(roomId, () => run('UPDATE photo_notes SET deleted = 1, updated_at = ? WHERE id = ?', now(), noteId));
}

/** 地点是共享字段：带上客户端看到的版本号，版本过期就拒绝并返回当前值，不静默覆盖。 */
export function setLocation(roomId: string, me: CurrentUser, photoId: string, location: unknown, baseVersion: unknown): Photo {
  const value = cleanText(location, LIMITS.photoLocation, '地点');
  const photo = findPhoto(roomId, photoId);
  if (value === photo.location) return photo;
  // 版本号检查和更新写在同一条 UPDATE 里：两个人同时改时，只有一个能成功。
  // 没改到（版本过期）就在事务里抛错，房间版本号不会白白 +1。
  commit(roomId, () => {
    const changed = run(`UPDATE photos SET location = ?, location_version = location_version + 1, location_updated_by = ?
      WHERE id = ? AND room_id = ? AND location_version = ? AND deleted = 0`, value, me.id, photoId, roomId, typeof baseVersion === 'number' ? baseVersion : -1);
    if (changed === 0) {
      const current = findPhoto(roomId, photoId);
      throw new HttpError(409, 'conflict', '对方刚改过地点', { location: current.location, locationVersion: current.locationVersion });
    }
  });
  return findPhoto(roomId, photoId);
}

/** 标签：相同文字去重，添加和移除是独立操作，重复请求结果相同。 */
export function addTag(roomId: string, me: CurrentUser, photoId: string, text: unknown): Photo {
  const photo = findPhoto(roomId, photoId);
  const value = cleanText(text, LIMITS.photoTag, '标签').replace(/^#/, '');
  if (!value) throw new HttpError(400, 'bad_request', '标签不能为空');
  if (photo.tags.some((t) => t.text === value)) return photo;
  if (photo.tags.length >= 20) throw new HttpError(400, 'bad_request', '一张照片最多 20 个标签');
  commit(roomId, () => run('INSERT OR IGNORE INTO photo_tags (photo_id, text, added_by, added_at) VALUES (?, ?, ?, ?)', photoId, value, me.id, now()));
  return findPhoto(roomId, photoId);
}

export function removeTag(roomId: string, photoId: string, text: unknown): Photo {
  const photo = findPhoto(roomId, photoId);
  const value = typeof text === 'string' ? text : '';
  if (!photo.tags.some((t) => t.text === value)) return photo;
  commit(roomId, () => run('DELETE FROM photo_tags WHERE photo_id = ? AND text = ?', photoId, value));
  return findPhoto(roomId, photoId);
}
