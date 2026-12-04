WITH events(user_id, happened_at, action, priority) AS (
  SELECT user_id, joined_at, '成为旅行本成员', 1 FROM room_members
  UNION ALL SELECT uploader_id, created_at, '上传照片', 2 FROM photos
  UNION ALL SELECT author_id, created_at, '添加照片备注', 2 FROM photo_notes
  UNION ALL SELECT added_by, added_at, '添加照片标签', 2 FROM photo_tags
  UNION ALL SELECT created_by, created_at, '新建行程', 3 FROM plan_items
  UNION ALL SELECT updated_by, updated_at, '更新行程', 2 FROM plan_items
  UNION ALL SELECT created_by, created_at, '新建账目', 3 FROM expenses
  UNION ALL SELECT updated_by, updated_at, '更新账目', 2 FROM expenses
  UNION ALL SELECT created_by, created_at, '登记还款', 2 FROM repayments
), ranked AS (
  SELECT user_id, happened_at, action,
         row_number() OVER (
           PARTITION BY user_id ORDER BY happened_at DESC, priority DESC, action
         ) AS position
  FROM events
)
SELECT u.name AS 昵称,
       strftime('%Y-%m-%d %H:%M', u.created_at, '+8 hours') AS 注册时间,
       coalesce(r.action, '暂无进房或内容操作记录') AS 最近一条可查操作,
       coalesce(strftime('%Y-%m-%d %H:%M', r.happened_at, '+8 hours'), '—') AS 操作时间
FROM users AS u
LEFT JOIN ranked AS r ON r.user_id = u.id AND r.position = 1
ORDER BY u.created_at DESC, u.name;
