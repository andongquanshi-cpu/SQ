// 数据库结构。PRAGMA user_version 记录已经执行到第几步：
// 以后加表或加字段，在 MIGRATIONS 末尾追加一步，不要改已有的步骤（服务器上已经执行过了）。
// 时间都存 ISO 字符串（UTC），是否删除存 0 / 1。
export const MIGRATIONS: string[] = [
  `
  CREATE TABLE users (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE,
    pin_salt   TEXT NOT NULL,
    pin_hash   TEXT NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE sessions (
    token      TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE rooms (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    invite_code TEXT NOT NULL,
    version     INTEGER NOT NULL DEFAULT 1,  -- 房间里任何共享内容变化都 +1，客户端据此判断要不要重新拉取
    created_at  TEXT NOT NULL
  ) STRICT;

  CREATE TABLE room_members (
    room_id   TEXT NOT NULL REFERENCES rooms(id),
    user_id   TEXT NOT NULL REFERENCES users(id),
    joined_at TEXT NOT NULL,
    PRIMARY KEY (room_id, user_id)
  ) STRICT;

  CREATE TABLE photos (
    id                  TEXT PRIMARY KEY,
    room_id             TEXT NOT NULL REFERENCES rooms(id),
    uploader_id         TEXT NOT NULL REFERENCES users(id),
    created_at          TEXT NOT NULL,
    width               INTEGER NOT NULL,
    height              INTEGER NOT NULL,
    location            TEXT NOT NULL DEFAULT '',
    location_version    INTEGER NOT NULL DEFAULT 0,
    location_updated_by TEXT REFERENCES users(id),
    deleted             INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1))
  ) STRICT;
  CREATE INDEX photos_by_room ON photos(room_id);

  CREATE TABLE photo_notes (
    id         TEXT PRIMARY KEY,
    photo_id   TEXT NOT NULL REFERENCES photos(id),
    author_id  TEXT NOT NULL REFERENCES users(id),
    text       TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted    INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1))
  ) STRICT;
  CREATE INDEX photo_notes_by_photo ON photo_notes(photo_id);

  CREATE TABLE photo_tags (
    photo_id TEXT NOT NULL REFERENCES photos(id),
    text     TEXT NOT NULL,
    added_by TEXT NOT NULL REFERENCES users(id),
    added_at TEXT NOT NULL,
    PRIMARY KEY (photo_id, text)  -- 同一张照片的相同标签只存一次
  ) STRICT;
  `,
];
