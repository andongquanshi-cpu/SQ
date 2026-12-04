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
  // 第 2 步（2026-11-05）：房间设置、照片拍摄时间、行程、账本、还款。
  `
  ALTER TABLE rooms ADD COLUMN destination TEXT NOT NULL DEFAULT '';
  ALTER TABLE rooms ADD COLUMN start_date TEXT;  -- 'YYYY-MM-DD'，没定时是 NULL
  ALTER TABLE rooms ADD COLUMN day_count INTEGER NOT NULL DEFAULT 5 CHECK (day_count BETWEEN 1 AND 60);
  ALTER TABLE rooms ADD COLUMN jpy_rate_micro INTEGER NOT NULL DEFAULT 48000;  -- 1 日元 = 0.048 元
  ALTER TABLE rooms ADD COLUMN settings_version INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE photos ADD COLUMN taken_at TEXT;  -- 拍摄时间，手机当地时间 'YYYY-MM-DDTHH:MM:SS'

  CREATE TABLE plan_items (
    id         TEXT PRIMARY KEY,
    room_id    TEXT NOT NULL REFERENCES rooms(id),
    day        INTEGER NOT NULL CHECK (day >= 0),  -- 0 表示出发前
    time       TEXT NOT NULL DEFAULT '',  -- 'HH:MM'，空字符串表示待定
    title      TEXT NOT NULL,
    place      TEXT NOT NULL DEFAULT '',
    note       TEXT NOT NULL DEFAULT '',
    status     TEXT NOT NULL DEFAULT 'plan' CHECK (status IN ('plan', 'done', 'cancel')),
    version    INTEGER NOT NULL DEFAULT 1,
    created_by TEXT NOT NULL REFERENCES users(id),
    updated_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted    INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1))
  ) STRICT;
  CREATE INDEX plan_items_by_room ON plan_items(room_id, day);

  -- 金额是整数：人民币存分，日元存元。cny_fen 是换算后的人民币分，expense_shares 的合计等于它。
  CREATE TABLE expenses (
    id         TEXT PRIMARY KEY,
    room_id    TEXT NOT NULL REFERENCES rooms(id),
    day        INTEGER NOT NULL CHECK (day >= 0),  -- 0 表示出发前
    name       TEXT NOT NULL,
    category   TEXT NOT NULL,
    currency   TEXT NOT NULL CHECK (currency IN ('CNY', 'JPY')),
    amount     INTEGER NOT NULL CHECK (amount > 0),
    rate_micro INTEGER NOT NULL CHECK (rate_micro > 0),  -- 1 日元 = rate_micro / 1000000 元；人民币费用是 1000000
    cny_fen    INTEGER NOT NULL CHECK (cny_fen > 0),
    payer_id   TEXT NOT NULL REFERENCES users(id),
    split_mode TEXT NOT NULL CHECK (split_mode IN ('equal', 'one', 'custom')),
    version    INTEGER NOT NULL DEFAULT 1,
    created_by TEXT NOT NULL REFERENCES users(id),
    updated_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted    INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1))  -- 1 表示已作废
  ) STRICT;
  CREATE INDEX expenses_by_room ON expenses(room_id);

  CREATE TABLE expense_shares (
    expense_id TEXT NOT NULL REFERENCES expenses(id),
    user_id    TEXT NOT NULL REFERENCES users(id),
    fen        INTEGER NOT NULL CHECK (fen >= 0),
    PRIMARY KEY (expense_id, user_id)
  ) STRICT;

  CREATE TABLE repayments (
    id         TEXT PRIMARY KEY,
    room_id    TEXT NOT NULL REFERENCES rooms(id),
    from_id    TEXT NOT NULL REFERENCES users(id),
    to_id      TEXT NOT NULL REFERENCES users(id),
    amount_fen INTEGER NOT NULL CHECK (amount_fen > 0),
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    deleted    INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),  -- 1 表示已撤销
    CHECK (from_id <> to_id)
  ) STRICT;
  CREATE INDEX repayments_by_room ON repayments(room_id);
  `,
  `
  ALTER TABLE rooms ADD COLUMN owner_id TEXT REFERENCES users(id);
  ALTER TABLE rooms ADD COLUMN capacity INTEGER NOT NULL DEFAULT 2 CHECK (capacity BETWEEN 1 AND 4);
  ALTER TABLE rooms ADD COLUMN archived_at TEXT;

  UPDATE rooms SET owner_id = (
    SELECT user_id FROM room_members WHERE room_id = rooms.id ORDER BY joined_at, user_id LIMIT 1
  );
  CREATE UNIQUE INDEX rooms_by_invite_code ON rooms(invite_code);
  CREATE INDEX active_rooms_by_owner ON rooms(owner_id) WHERE archived_at IS NULL;
  CREATE INDEX memberships_by_user ON room_members(user_id);
  `,
  `
  CREATE TABLE ledger_attachments (
    id           TEXT PRIMARY KEY,
    expense_id   TEXT UNIQUE REFERENCES expenses(id),
    repayment_id TEXT UNIQUE REFERENCES repayments(id),
    uploader_id  TEXT NOT NULL REFERENCES users(id),
    file_key     TEXT NOT NULL UNIQUE,
    CHECK ((expense_id IS NULL) <> (repayment_id IS NULL))
  ) STRICT;
  `,
  // 第 5 步：只替换带有旧币种限制的列，保留原表、分摊行、图片引用和历史人民币结算金额。
  `
  ALTER TABLE rooms ADD COLUMN default_currency TEXT NOT NULL DEFAULT 'JPY'
    CHECK (default_currency IN ('CNY','JPY','KRW','THB','USD','EUR','HKD'));
  -- 旧旅行本保留已设置的日元汇率。新旅行本默认使用自动参考汇率。
  CREATE TABLE room_rates (
    room_id    TEXT NOT NULL REFERENCES rooms(id),
    currency   TEXT NOT NULL CHECK (currency IN ('JPY','KRW','THB','USD','EUR','HKD')),
    rate_micro INTEGER NOT NULL CHECK (rate_micro > 0),
    PRIMARY KEY (room_id, currency)
  ) STRICT;
  INSERT INTO room_rates (room_id, currency, rate_micro) SELECT id, 'JPY', jpy_rate_micro FROM rooms;

  ALTER TABLE expenses RENAME COLUMN currency TO old_currency;
  ALTER TABLE expenses ADD COLUMN currency TEXT NOT NULL DEFAULT 'CNY'
    CHECK (currency IN ('CNY','JPY','KRW','THB','USD','EUR','HKD'));
  ALTER TABLE expenses ADD COLUMN rate_source TEXT NOT NULL DEFAULT 'actual'
    CHECK (rate_source IN ('actual','manual','reference'));
  UPDATE expenses SET currency = old_currency,
    rate_source = CASE WHEN old_currency = 'JPY' THEN 'reference' ELSE 'actual' END;
  ALTER TABLE expenses DROP COLUMN old_currency;
  ALTER TABLE expenses ADD COLUMN split_currency TEXT NOT NULL DEFAULT 'CNY'
    CHECK (split_currency IN ('CNY','JPY','KRW','THB','USD','EUR','HKD'));
  ALTER TABLE expenses ADD COLUMN derived_total INTEGER NOT NULL DEFAULT 0 CHECK (derived_total IN (0,1));
  ALTER TABLE expense_shares ADD COLUMN original_amount INTEGER CHECK (original_amount >= 0);
  `,
  // 第 6 步：一次性统一房间默认币种，同时更改后续建房的数据库默认值。
  // 仅重置房间偏好，已保存的账单、分摊与各币种的固定汇率不变。
  `
  UPDATE rooms SET settings_version = settings_version + 1, version = version + 1
    WHERE default_currency <> 'CNY';
  ALTER TABLE rooms DROP COLUMN default_currency;
  ALTER TABLE rooms ADD COLUMN default_currency TEXT NOT NULL DEFAULT 'CNY'
    CHECK (default_currency IN ('CNY','JPY','KRW','THB','USD','EUR','HKD'));
  `,
  // 第 7 步：仅记录相对上传原图的顺时针角度。原文件不变，旧照片沿用原方向。
  `
  ALTER TABLE photos ADD COLUMN rotation INTEGER NOT NULL DEFAULT 0
    CHECK (rotation IN (0,90,180,270));
  `,
];
