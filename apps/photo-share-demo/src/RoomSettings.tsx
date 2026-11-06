// 房间信息页：改房间设置
import { useState } from 'react';
import { api } from './api.ts';
import { Sheet, useAction, conflictOf, Avatar } from './ui.tsx';
import { isDateKey, MAX_DAYS } from '../shared/days.ts';
import type { TripSnapshot, TripInfo } from '../shared/types.ts';

export function RoomSettings({ snap, onClose }: { snap: TripSnapshot; onClose: () => void }) {
  const [editing, setEditing] = useState(false);

  return (
    <Sheet title="房间信息" onBack={onClose}>
      <div className="settings-list">
        <div className="settings-item">
          <span className="muted">房间名</span>
          <span>{snap.trip.name}</span>
        </div>
        <div className="settings-item">
          <span className="muted">目的地</span>
          <span>{snap.trip.destination || '未设置'}</span>
        </div>
        <div className="settings-item">
          <span className="muted">出发日期</span>
          <span>{snap.trip.startDate || '未设置'}</span>
        </div>
        <div className="settings-item">
          <span className="muted">天数</span>
          <span>{snap.trip.dayCount} 天</span>
        </div>
        <div className="settings-item">
          <span className="muted">日元汇率</span>
          <span>1 JPY = {snap.trip.jpyRate} CNY</span>
        </div>
        <button className="settings-item" onClick={() => setEditing(true)}>
          <span>修改房间设置</span>
          <span className="muted">›</span>
        </button>
      </div>

      <div className="settings-list" style={{ marginTop: 24 }}>
        <div className="settings-item">
          <span className="muted">成员</span>
        </div>
        {snap.members.map((m) => (
          <div key={m.id} className="member-item">
            <Avatar name={m.name} me={m.id === snap.me.id} />
            <span>{m.name}{m.id === snap.me.id && '（我）'}</span>
          </div>
        ))}
      </div>

      {snap.trip.inviteCode && (
        <p className="notice" style={{ marginTop: 24 }}>
          邀请码：<strong>{snap.trip.inviteCode}</strong>
          <br />
          另一个人用这个邀请码登录后，房间就满员了。
        </p>
      )}

      {editing && <EditRoomSheet snap={snap} onClose={() => setEditing(false)} />}
    </Sheet>
  );
}

function EditRoomSheet({ snap, onClose }: { snap: TripSnapshot; onClose: () => void }) {
  const [name, setName] = useState(snap.trip.name);
  const [destination, setDestination] = useState(snap.trip.destination);
  const [startDate, setStartDate] = useState(snap.trip.startDate ?? '');
  const [dayCount, setDayCount] = useState(String(snap.trip.dayCount));
  const [jpyRate, setJpyRate] = useState(String(snap.trip.jpyRate));
  const { busy, error, setError, run } = useAction();

  const save = async () => {
    if (!name.trim()) {
      setError('房间名不能为空');
      return;
    }
    const days = parseInt(dayCount, 10);
    if (!(days >= 1 && days <= MAX_DAYS)) {
      setError(`天数要在 1–${MAX_DAYS} 之间`);
      return;
    }
    const rate = parseFloat(jpyRate);
    if (!(rate >= 0.001 && rate <= 1)) {
      setError('汇率要在 0.001 到 1 之间');
      return;
    }
    if (startDate && !isDateKey(startDate)) {
      setError('日期格式不对');
      return;
    }

    const ok = await run(async () => {
      await api.updateRoom(
        { name: name.trim(), destination: destination.trim(), startDate: startDate || null, dayCount: days, jpyRate: rate },
        snap.trip.settingsVersion
      ).catch((e) => {
        const cur = conflictOf<TripInfo>(e);
        if (cur) {
          setName(cur.name);
          setDestination(cur.destination);
          setStartDate(cur.startDate ?? '');
          setDayCount(String(cur.dayCount));
          setJpyRate(String(cur.jpyRate));
        }
        throw e;
      });
    });
    if (ok) onClose();
  };

  return (
    <Sheet title="修改房间设置" onBack={onClose} backLabel="取消" action={
      <button className="link" disabled={busy} onClick={save}>保存</button>
    } z={6}>
      <label className="field req">
        <span>房间名</span>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={30} />
      </label>

      <label className="field">
        <span>目的地</span>
        <input value={destination} onChange={(e) => setDestination(e.target.value)} placeholder="例如：名古屋 · 长野" maxLength={40} />
      </label>

      <label className="field">
        <span>出发日期</span>
        <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        <span className="muted small">不填时，行程和相册按"第 N 天"显示</span>
      </label>

      <label className="field req">
        <span>天数（1–{MAX_DAYS}）</span>
        <input type="number" inputMode="numeric" value={dayCount} onChange={(e) => setDayCount(e.target.value)} />
      </label>

      <label className="field req">
        <span>日元汇率（1 JPY = 多少 CNY）</span>
        <input type="number" inputMode="decimal" step="0.001" value={jpyRate} onChange={(e) => setJpyRate(e.target.value)} />
      </label>

      {error && <p className="error">{error}</p>}
    </Sheet>
  );
}
