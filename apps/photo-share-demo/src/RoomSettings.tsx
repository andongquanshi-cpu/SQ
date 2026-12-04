// 房间信息页：改房间设置
import { useEffect, useRef, useState } from 'react';
import { roomApi } from './api.ts';
import { Sheet, useAction, conflictOf, Avatar, copyText } from './ui.tsx';
import { DateWheelField } from './DateWheelField.tsx';
import type { invitationFor } from './trip.ts';
import { isDateKey, MAX_DAYS } from '../shared/days.ts';
import { LIMITS } from '../shared/limits.ts';
import { CURRENCIES, CURRENCY_NAMES, formatFen, validRate } from '../shared/money.ts';
import type { Currency, TripSnapshot, TripInfo } from '../shared/types.ts';

type Refresh = () => Promise<void>;

export function RoomSettings({ snap, invitation, refresh, onClose }: {
  snap: TripSnapshot; invitation: ReturnType<typeof invitationFor>; refresh: Refresh; onClose: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const { busy, error, setError, run } = useAction();
  const owner = snap.trip.ownerId === snap.me.id;
  const archived = Boolean(snap.trip.archivedAt);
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
    <Sheet className="journal-sheet room-info" title="房间信息" onBack={onClose}
      action={owner && !archived && <button type="button" className="link" onClick={() => setEditing(true)}>编辑</button>}>
      {invitation.kind === 'code' && <RoomInvite code={invitation.code} remaining={invitation.remaining} />}
      <div className="settings-list">
        <div className="settings-item">
          <span className="muted">旅行名称</span>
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
          <span className="muted">默认币种</span>
          <span>{CURRENCY_NAMES[snap.trip.defaultCurrency]} {snap.trip.defaultCurrency}</span>
        </div>
        {snap.trip.defaultCurrency !== 'CNY' && <div className="settings-item">
          <span className="muted">{snap.trip.fixedCurrencies.includes(snap.trip.defaultCurrency) ? '固定汇率' : '参考汇率'}</span>
          <span>1 {snap.trip.defaultCurrency} = {snap.trip.rates[snap.trip.defaultCurrency]} 元
            {!snap.trip.fixedCurrencies.includes(snap.trip.defaultCurrency) && <small className="muted"> · {snap.trip.rateDate}</small>}
          </span>
        </div>}
      </div>

      <div className="settings-list members">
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

      {invitation.kind === 'notice' && <p className="invite-state muted small" role="status">{invitation.message}</p>}

      {owner && (
        <div className="trip-archive-actions">
          {archived ? (
            <>
              <p className="muted small">恢复会占用一个自建名额。若已有 3 趟进行中的自建旅行，请先归档一趟。</p>
              <button type="button" className="btn" disabled={busy} onClick={changeArchive}>恢复旅行</button>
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
            <button type="button" className="btn" onClick={() => setConfirming(true)}>归档旅行</button>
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
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(''), 3000);
    return () => window.clearTimeout(timer);
  }, [message]);

  const copy = async () => {
    if (await copyText(code)) {
      button.current?.focus({ preventScroll: true });
      setMessage('已复制');
    } else {
      field.current?.focus();
      field.current?.select();
      setMessage('长按邀请码即可复制。');
    }
  };

  return (
    <section className="room-invitation" aria-label="邀请同行">
      <div className="invite-summary"><strong>房间邀请码</strong><span className="muted small">剩余 {remaining} 席</span></div>
      <div className="invite-code">
        <input className="invite-code-value" ref={field} aria-label="房间邀请码" value={code} readOnly
          onFocus={(event) => event.currentTarget.select()} />
        <button type="button" className="link" ref={button} onClick={copy} aria-label="复制邀请码">复制</button>
      </div>
      <p className="muted small" role="status">{message || '请只发给同行人，凭码即可加入。'}</p>
    </section>
  );
}

type SettingsField = 'name' | 'startDate' | 'dayCount' | 'rate';

function EditRoomSheet({ snap, refresh, onClose }: { snap: TripSnapshot; refresh: Refresh; onClose: () => void }) {
  const [name, setName] = useState(snap.trip.name);
  const [destination, setDestination] = useState(snap.trip.destination);
  const [startDate, setStartDate] = useState(snap.trip.startDate ?? '');
  const [dayCount, setDayCount] = useState(String(snap.trip.dayCount));
  const [currency, setCurrency] = useState(snap.trip.defaultCurrency);
  const [baseTrip, setBaseTrip] = useState(snap.trip);
  const [overrides, setOverrides] = useState<Partial<Record<Currency, string | null>>>({});
  const rateInput = overrides[currency] === undefined
    ? baseTrip.fixedCurrencies.includes(currency) ? String(baseTrip.rates[currency]) : null
    : overrides[currency];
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
    const control = fields.current?.querySelector<HTMLElement>(`[name="${field}"]`);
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
    if (!name.trim()) return invalid('name', '旅行名称不能为空');
    const days = Number(dayCount);
    if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) return invalid('dayCount', `天数要是 1–${MAX_DAYS} 之间的整数`);
    const rates: Partial<Record<Currency, number | null>> = {};
    for (const code of CURRENCIES) {
      const value = overrides[code];
      if (value === undefined) continue;
      if (value !== null && (!/^\d+(?:\.\d{0,6})?$/.test(value.trim()) || !validRate(code, Number(value)))) {
        setCurrency(code);
        return invalid('rate', code + ' 汇率需大于 0、最多 6 位小数且不超过 100');
      }
      rates[code] = value === null ? null : Number(value);
    }
    if (startDate && !isDateKey(startDate)) return invalid('startDate', '日期格式不对');

    setFieldError(null);
    const ok = await run(async () => {
      try {
        await roomApi(snap.trip.id).updateRoom(
          { name: name.trim(), destination: destination.trim(), startDate: startDate || null, dayCount: days,
            defaultCurrency: currency, rates, jpyRate: rates.JPY ?? baseTrip.jpyRate },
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
    setCurrency(trip.defaultCurrency);
    setBaseTrip(trip);
    setOverrides({});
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
          <span>旅行名称</span>
          <input name="name" value={name} onChange={(e) => { setName(e.target.value); clearFieldError('name'); }} maxLength={LIMITS.roomName}
            aria-invalid={fieldError?.field === 'name'} />
          {fieldMessage('name')}
        </label>

        <label className="field">
          <span>目的地</span>
          <input value={destination} onChange={(e) => setDestination(e.target.value)} placeholder="例如：名古屋 · 长野" maxLength={LIMITS.destination} />
        </label>

        <div className="field">
          <span>出发日期</span>
          <DateWheelField label="出发日期" name="startDate" value={startDate}
            onChange={(value) => { setStartDate(value); clearFieldError('startDate'); }} invalid={fieldError?.field === 'startDate'} />
          <span className="muted small">未填日期时，行程和相册按「第几天」显示。</span>
          {fieldMessage('startDate')}
        </div>

        <label className="field req">
          <span>天数（1–{MAX_DAYS}）</span>
          <input name="dayCount" type="number" inputMode="numeric" value={dayCount} onChange={(e) => { setDayCount(e.target.value); clearFieldError('dayCount'); }}
            aria-invalid={fieldError?.field === 'dayCount'} />
          {fieldMessage('dayCount')}
        </label>

        <label className="field">
          <span>默认记账币种</span>
          <select value={currency} onChange={e => { setCurrency(e.target.value as Currency); clearFieldError('rate'); }}>
            {CURRENCIES.map(code => <option key={code} value={code}>{CURRENCY_NAMES[code]} {code}</option>)}
          </select>
        </label>
        {currency !== 'CNY' && <div className="field">
          {rateInput == null ? <>
            <span className="muted small">{baseTrip.fixedCurrencies.includes(currency)
              ? '保存后恢复自动更新参考汇率'
              : `欧洲央行参考汇率 · ${baseTrip.rateDate} · 1 ${currency} ≈ ${baseTrip.rates[currency]} 元`}</span>
            <button type="button" className="link small" style={{ justifySelf: 'start' }}
              onClick={() => setOverrides({ ...overrides, [currency]: String(baseTrip.rates[currency]) })}>使用固定汇率</button>
          </> : <>
            <label htmlFor="room-rate">固定汇率（1 {currency} 折合人民币）</label>
            <input id="room-rate" name="rate" inputMode="decimal" value={rateInput}
              onChange={e => { setOverrides({ ...overrides, [currency]: e.target.value }); clearFieldError('rate'); }}
              aria-invalid={fieldError?.field === 'rate'} />
            {fieldMessage('rate')}
            <button type="button" className="link small" style={{ justifySelf: 'start' }}
              onClick={() => { setOverrides({ ...overrides, [currency]: null }); clearFieldError('rate'); }}>恢复自动更新</button>
          </>}
          <span className="muted small">仅影响新账，填写实付金额时按实付结算。</span>
        </div>}
      </div>
    </Sheet>
  );
}
