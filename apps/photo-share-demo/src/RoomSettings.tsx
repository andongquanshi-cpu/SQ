// 房间信息页：改房间设置
import { useEffect, useRef, useState } from 'react';
import { roomApi } from './api.ts';
import { Sheet, useAction, conflictOf, Avatar, copyText } from './ui.tsx';
import { isDateKey, MAX_DAYS } from '../shared/days.ts';
import { LIMITS } from '../shared/limits.ts';
import { formatFen } from '../shared/money.ts';
import type { TripSnapshot, TripInfo } from '../shared/types.ts';

type Refresh = () => Promise<void>;

export function RoomSettings({ snap, refresh, onClose }: { snap: TripSnapshot; refresh: Refresh; onClose: () => void }) {
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const { busy, error, setError, run } = useAction();
  const owner = snap.trip.ownerId === snap.me.id;
  const archived = Boolean(snap.trip.archivedAt);
  const remaining = snap.trip.capacity - snap.members.length;
  const balances = snap.members
    .map((member) => ({ name: member.name, balance: snap.ledger.balances[member.id] ?? 0 }))
    .filter(({ balance }) => balance !== 0);

  const changeArchive = async () => {
    const trip = roomApi(snap.trip.id);
    const success = await run(async () => {
      try {
        if (archived) await trip.restore();
        else await trip.archive(snap.version, balances.length > 0);
      } finally {
        await refresh();
      }
    });
    if (success) setConfirming(false);
  };

  return (
    <Sheet title="房间信息" onBack={onClose}>
      {owner && !archived && snap.trip.inviteCode && <RoomInvite code={snap.trip.inviteCode} remaining={remaining} />}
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
        {owner && !archived && (
          <button className="settings-item" onClick={() => setEditing(true)}>
            <span>修改房间设置</span>
            <span className="muted">›</span>
          </button>
        )}
      </div>

      <div className="settings-list" style={{ marginTop: 24 }}>
        <div className="settings-item">
          <span className="muted">成员</span>
          <span>{snap.members.length}/{snap.trip.capacity} 人</span>
        </div>
        {snap.members.map((m) => (
          <div key={m.id} className="member-item">
            <Avatar name={m.name} me={m.id === snap.me.id} />
            <span>{m.name}{m.id === snap.me.id && '（我）'}</span>
            {m.id === snap.trip.ownerId && <span className="muted small">房主</span>}
          </div>
        ))}
      </div>

      {owner && !archived && remaining === 0 && <p className="muted small">旅行本已满员。</p>}

      {owner && (
        <div className="trip-archive-actions">
          {archived ? (
            <>
              <p className="muted small">恢复会占用一个进行中名额。若已满 3 本，请先归档一本。</p>
              <button type="button" className="btn" disabled={busy} onClick={changeArchive}>恢复旅行本</button>
            </>
          ) : confirming ? (
            <>
              <div className="notice">
                <p>归档会释放一个进行中名额。原成员仍可回看，恢复前暂停编辑和加入。</p>
                {balances.length > 0 && (
                  <>
                    <p><strong>还有未结清的 AA</strong></p>
                    <ul>
                      {balances.map(({ name, balance }) => (
                        <li key={name}>{name} {balance > 0 ? '待收' : '待付'} {formatFen(Math.abs(balance))}</li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
              <div className="row">
                <button type="button" className="btn" disabled={busy} onClick={() => { setConfirming(false); setError(''); }}>取消</button>
                <button type="button" className="btn primary" disabled={busy} onClick={changeArchive}>确认归档</button>
              </div>
            </>
          ) : (
            <button type="button" className="btn" onClick={() => setConfirming(true)}>归档旅行本</button>
          )}
          {error && <p className="error" role="alert">{error}</p>}
        </div>
      )}
      {editing && owner && !archived && <EditRoomSheet snap={snap} refresh={refresh} onClose={() => setEditing(false)} />}
    </Sheet>
  );
}

function RoomInvite({ code, remaining }: { code: string; remaining: number }) {
  const field = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [message, setMessage] = useState('');
  const copy = async () => {
    if (await copyText(code)) {
      button.current?.focus({ preventScroll: true });
      setMessage('邀请码已复制，可以发给同行朋友。');
    } else {
      field.current?.focus();
      field.current?.select();
      setMessage('请长按已选中的邀请码进行复制。');
    }
  };

  return (
    <section className="notice" aria-label="邀请同行">
      <strong>房间邀请码</strong>
      <div className="invite-code">
        <input className="invite-code-value" ref={field} aria-label="房间邀请码" value={code} readOnly
          onFocus={(event) => event.currentTarget.select()} />
        <button type="button" className="btn" ref={button} onClick={copy}>复制邀请码</button>
      </div>
      <p className="small">还有 {remaining} 个席位。朋友可在注册或加入旅行本时填写。</p>
      {message && <p className="small" role="status">{message}</p>}
    </section>
  );
}

type SettingsField = 'name' | 'startDate' | 'dayCount' | 'jpyRate';

function EditRoomSheet({ snap, refresh, onClose }: { snap: TripSnapshot; refresh: Refresh; onClose: () => void }) {
  const [name, setName] = useState(snap.trip.name);
  const [destination, setDestination] = useState(snap.trip.destination);
  const [startDate, setStartDate] = useState(snap.trip.startDate ?? '');
  const [dayCount, setDayCount] = useState(String(snap.trip.dayCount));
  const [jpyRate, setJpyRate] = useState(String(snap.trip.jpyRate));
  const [baseVersion, setBaseVersion] = useState(snap.trip.settingsVersion);
  const [latest, setLatest] = useState<TripInfo | null>(null);
  const [fieldError, setFieldError] = useState<{ field: SettingsField; message: string } | null>(null);
  const fields = useRef<HTMLDivElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const { busy, error, setError, run } = useAction();

  useEffect(() => {
    if (latest) feedback.current?.focus();
  }, [latest]);
  useEffect(() => {
    if (error && !latest) feedback.current?.focus();
  }, [error, latest]);

  const invalid = (field: SettingsField, message: string) => {
    setError('');
    setFieldError({ field, message });
    const control = fields.current?.querySelector<HTMLInputElement>(`input[name="${field}"]`);
    control?.focus({ preventScroll: true });
    control?.scrollIntoView({ block: 'center' });
  };

  const fieldMessage = (field: SettingsField) => fieldError?.field === field
    ? <span className="error" role="alert">{fieldError.message}</span>
    : null;

  const clearFieldError = (field: SettingsField) => {
    if (fieldError?.field === field) setFieldError(null);
  };

  const save = async (version: number) => {
    if (busy) return;
    if (!name.trim()) return invalid('name', '房间名不能为空');
    const days = Number(dayCount);
    if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) return invalid('dayCount', `天数要是 1–${MAX_DAYS} 之间的整数`);
    const rate = Number(jpyRate);
    if (!(rate >= 0.001 && rate <= 1)) return invalid('jpyRate', '汇率要在 0.001 到 1 之间');
    if (startDate && !isDateKey(startDate)) return invalid('startDate', '日期格式不对');

    setFieldError(null);
    const ok = await run(async () => {
      try {
        await roomApi(snap.trip.id).updateRoom(
          { name: name.trim(), destination: destination.trim(), startDate: startDate || null, dayCount: days, jpyRate: rate },
          version
        );
      } catch (e) {
        const cur = conflictOf<TripInfo>(e);
        if (cur) {
          setLatest(cur);
          await refresh();
        }
        throw e;
      }
      await refresh();
    });
    if (ok) onClose();
  };

  const loadLatest = (trip: TripInfo) => {
    setName(trip.name);
    setDestination(trip.destination);
    setStartDate(trip.startDate ?? '');
    setDayCount(String(trip.dayCount));
    setJpyRate(String(trip.jpyRate));
    setBaseVersion(trip.settingsVersion);
    setLatest(null);
    setError('');
    setFieldError(null);
  };

  return (
    <Sheet title="修改房间设置" onBack={onClose} backLabel="取消" action={
      <button type="button" className="link" disabled={busy || !!latest} onClick={() => save(baseVersion)}>保存</button>
    } z={6}>
      {latest ? (
        <div className="notice form-conflict" ref={feedback} tabIndex={-1}>
          <p role="alert">房间设置刚有更新，你填写的内容还在。载入最新设置会替换当前填写。</p>
          {error && <p className="error small">{error}</p>}
          <div className="row">
            <button type="button" className="btn" disabled={busy} onClick={() => loadLatest(latest)}>载入最新设置</button>
            <button type="button" className="btn primary" disabled={busy} onClick={() => save(latest.settingsVersion)}>用我的填写保存</button>
          </div>
        </div>
      ) : error && <div className="error" role="alert" ref={feedback} tabIndex={-1}>{error}</div>}

      <div ref={fields}>
        <label className="field req">
          <span>房间名</span>
          <input name="name" value={name} onChange={(e) => { setName(e.target.value); clearFieldError('name'); }} maxLength={LIMITS.roomName}
            aria-invalid={fieldError?.field === 'name'} />
          {fieldMessage('name')}
        </label>

        <label className="field">
          <span>目的地</span>
          <input value={destination} onChange={(e) => setDestination(e.target.value)} placeholder="例如：名古屋 · 长野" maxLength={LIMITS.destination} />
        </label>

        <label className="field">
          <span>出发日期</span>
          <input name="startDate" type="date" value={startDate} onChange={(e) => { setStartDate(e.target.value); clearFieldError('startDate'); }}
            aria-invalid={fieldError?.field === 'startDate'} />
          <span className="muted small">未填日期时，行程和相册按「第几天」显示。</span>
          {fieldMessage('startDate')}
        </label>

        <label className="field req">
          <span>天数（1–{MAX_DAYS}）</span>
          <input name="dayCount" type="number" inputMode="numeric" value={dayCount} onChange={(e) => { setDayCount(e.target.value); clearFieldError('dayCount'); }}
            aria-invalid={fieldError?.field === 'dayCount'} />
          {fieldMessage('dayCount')}
        </label>

        <label className="field req">
          <span>日元汇率（1 JPY = 多少 CNY）</span>
          <input name="jpyRate" type="number" inputMode="decimal" step="0.001" value={jpyRate} onChange={(e) => { setJpyRate(e.target.value); clearFieldError('jpyRate'); }}
            aria-invalid={fieldError?.field === 'jpyRate'} />
          {fieldMessage('jpyRate')}
        </label>
      </div>
    </Sheet>
  );
}
