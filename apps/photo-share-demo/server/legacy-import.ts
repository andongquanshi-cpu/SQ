// 把换成 SQLite 之前的 db.json 导入数据库。只在数据库还没有房间时运行一次，由 store.ts 放在事务里调用。
// 这里直接用 db.prepare，不用 store.ts 的工具函数：store.ts 在初始化过程中调用本文件，那时它的导出还不能用。
import fs from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';

interface LegacyDb {
  trip: { id: string; name: string; inviteCode: string };
  members: { id: string; name: string; joinedAt: string; pinSalt: string; pinHash: string }[];
  sessions: Record<string, string>;
  photos: {
    id: string; uploaderId: string; createdAt: string; width: number; height: number;
    location: string; locationVersion: number; locationUpdatedBy: string | null;
    tags: { text: string; addedBy: string; addedAt: string }[]; deleted: boolean;
  }[];
  notes: { id: string; photoId: string; authorId: string; text: string; createdAt: string; updatedAt: string; deleted: boolean }[];
  version: number;
}

export function importLegacyJson(db: DatabaseSync, file: string, at: string): void {
  const d = JSON.parse(fs.readFileSync(file, 'utf8')) as LegacyDb;
  const q = (sql: string) => db.prepare(sql);

  q('INSERT INTO rooms (id, name, invite_code, version, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(d.trip.id, d.trip.name, d.trip.inviteCode, d.version, d.members[0]?.joinedAt ?? at);

  const user = q('INSERT INTO users (id, name, pin_salt, pin_hash, created_at) VALUES (?, ?, ?, ?, ?)');
  const member = q('INSERT INTO room_members (room_id, user_id, joined_at) VALUES (?, ?, ?)');
  for (const m of d.members) {
    user.run(m.id, m.name, m.pinSalt, m.pinHash, m.joinedAt);
    member.run(d.trip.id, m.id, m.joinedAt);
  }
  q(`UPDATE rooms SET owner_id = (
    SELECT user_id FROM room_members WHERE room_id = ? ORDER BY joined_at, user_id LIMIT 1
  ) WHERE id = ?`).run(d.trip.id, d.trip.id);

  // 已登录的手机不用重新登录。
  const memberIds = new Set(d.members.map((m) => m.id));
  const session = q('INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)');
  for (const [token, userId] of Object.entries(d.sessions)) {
    if (memberIds.has(userId)) session.run(token, userId, at);
  }

  const photo = q(`INSERT INTO photos (id, room_id, uploader_id, created_at, width, height,
    location, location_version, location_updated_by, deleted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const tag = q('INSERT OR IGNORE INTO photo_tags (photo_id, text, added_by, added_at) VALUES (?, ?, ?, ?)');
  for (const p of d.photos) {
    photo.run(p.id, d.trip.id, p.uploaderId, p.createdAt, p.width, p.height,
      p.location, p.locationVersion, p.locationUpdatedBy, p.deleted ? 1 : 0);
    for (const t of p.tags) tag.run(p.id, t.text, t.addedBy, t.addedAt);
  }

  const note = q(`INSERT INTO photo_notes (id, photo_id, author_id, text, created_at, updated_at, deleted)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  for (const n of d.notes) note.run(n.id, n.photoId, n.authorId, n.text, n.createdAt, n.updatedAt, n.deleted ? 1 : 0);
}
