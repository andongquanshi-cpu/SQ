// 行程页：日期条 + 按天分组的行程列表 + 添加行程
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { allDays, dayName, daySub, sortPlans, who, defaultPlanDay } from './trip.ts';
import { DiaryIcon, Empty, Sheet, Pills, ConfirmButton, TripDayField, useAction, conflictOf, fmtTime } from './ui.tsx';
import { roomApi, newId } from './api.ts';
import { LIMITS } from '../shared/limits.ts';
import type { PlanItem, PlanStatus, TripSnapshot } from '../shared/types.ts';

const STATUS_OPTS = [
  { value: 'plan' as const, label: '计划' },
  { value: 'done' as const, label: '完成' },
  { value: 'cancel' as const, label: '取消' },
];

/** 从首页点「写计划」时，打开行程页就直接新建。 */
export function Plans({ snap, refresh, startAdding, selectedDay, onDayChange }: {
  snap: TripSnapshot;
  refresh: () => Promise<void>;
  startAdding: boolean;
  selectedDay: number | null;
  onDayChange: (day: number) => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [creating, setCreating] = useState(startAdding);
  const dayRail = useRef<HTMLDivElement>(null);
  const selectedButton = useRef<HTMLButtonElement>(null);
  const archived = Boolean(snap.trip.archivedAt);
  const day = Math.min(selectedDay ?? defaultPlanDay(snap.trip), snap.trip.dayCount);

  useLayoutEffect(() => {
    const rail = dayRail.current;
    const button = selectedButton.current;
    if (!rail || !button) return;
    const railRect = rail.getBoundingClientRect();
    const buttonRect = button.getBoundingClientRect();
    if (buttonRect.left < railRect.left || buttonRect.right > railRect.right) {
      // 只滚动日期条，避免把页面跟着带走。
      rail.scrollLeft += (buttonRect.left + buttonRect.right - railRect.left - railRect.right) / 2;
    }
  }, [day, snap.trip.dayCount, snap.trip.startDate]);

  const items = sortPlans(snap.plans.filter((p) => p.day === day));
  const open = editing ? snap.plans.find((p) => p.id === editing) ?? null : null;

  return (
    <div className="page">
      <div className="day-tabs" ref={dayRail} role="group" aria-label="行程日期">
        {allDays(snap.trip).map((d) => (
          <button key={d} type="button" ref={d === day ? selectedButton : undefined}
            className={d === day ? 'active' : ''} aria-pressed={d === day} onClick={() => onDayChange(d)}>
            <span className="day-main">{dayName(snap.trip, d)}</span>
            {daySub(snap.trip, d) && <span className="day-sub">{daySub(snap.trip, d)}</span>}
          </button>
        ))}
      </div>

      {items.length === 0 && <Empty title="还没有安排" hint={archived ? undefined : '可以先写一条计划'} scene="map" />}

      <div className="plan-list">
        {items.map((p) => (
          <button key={p.id} type="button" className={`plan-card status-${p.status}`} onClick={() => setEditing(p.id)}>
            <span className="plan-time">{p.time || '待定'}</span>
            <div className="plan-main">
              <h3>{p.title}</h3>
              {p.place && <p className="muted small">{p.place}</p>}
            </div>
          </button>
        ))}
      </div>

      {!archived && <button type="button" className="fab" onClick={() => setCreating(true)}><DiaryIcon name="plus" />添加行程</button>}

      {open && (archived
        ? <Sheet title="行程详情" onBack={() => setEditing(null)}>
            <h3>{open.title}</h3>
            <p>{dayName(snap.trip, open.day)} · {open.time || '待定'} · {STATUS_OPTS.find((option) => option.value === open.status)?.label}</p>
            {open.place && <p>{open.place}</p>}
            {open.note && <p style={{ whiteSpace: 'pre-wrap' }}>{open.note}</p>}
            <p className="muted small">{who(snap, open.createdBy)} 创建于 {fmtTime(open.createdAt)}</p>
          </Sheet>
        : <PlanEdit snap={snap} plan={open} refresh={refresh} onClose={() => setEditing(null)} />)}
      {!archived && creating && <PlanEdit snap={snap} plan={null} day={day} refresh={refresh} onClose={() => setCreating(false)} />}
    </div>
  );
}

function PlanEdit({ snap, plan, day: initDay, refresh, onClose }: {
  snap: TripSnapshot; plan: PlanItem | null; day?: number; refresh: () => Promise<void>; onClose: () => void;
}) {
  const isNew = !plan;
  const [day, setDay] = useState(plan?.day ?? initDay ?? 1);
  const [time, setTime] = useState(plan?.time ?? '');
  const [title, setTitle] = useState(plan?.title ?? '');
  const [place, setPlace] = useState(plan?.place ?? '');
  const [note, setNote] = useState(plan?.note ?? '');
  const [status, setStatus] = useState<PlanStatus>(plan?.status ?? 'plan');
  const [id] = useState(() => plan?.id ?? newId());
  const [baseVersion, setBaseVersion] = useState(plan?.version ?? 0);
  const [latestPlan, setLatestPlan] = useState<PlanItem | null>(null);
  const [titleError, setTitleError] = useState(false);
  const titleInput = useRef<HTMLInputElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const titleErrorId = useId();
  const { busy, error, setError, run } = useAction();
  const api = roomApi(snap.trip.id);

  useEffect(() => {
    if (error) feedback.current?.focus();
  }, [error]);

  const loadLatest = (current: PlanItem) => {
    setDay(current.day);
    setTime(current.time);
    setTitle(current.title);
    setPlace(current.place);
    setNote(current.note);
    setStatus(current.status);
    setBaseVersion(current.version);
    setTitleError(false);
    setLatestPlan(null);
    setError('');
  };

  const save = async (version = baseVersion) => {
    if (!title.trim()) {
      setTitleError(true);
      titleInput.current?.focus();
      return;
    }
    setTitleError(false);
    const ok = await run(async () => {
      const input = { day, time: time.trim(), title: title.trim(), place: place.trim(), note: note.trim(), status };
      if (isNew) {
        await api.createPlan(id, input);
      } else {
        await api.updatePlan(plan.id, input, version).catch(async (e) => {
          const current = conflictOf<PlanItem>(e);
          if (current) {
            setLatestPlan(current);
            await refresh();
          }
          throw e;
        });
      }
      // 不只靠实时通知：通知断了（比如刚从后台回来）也要马上看到自己刚保存的内容
      await refresh();
    });
    if (ok) onClose();
  };

  const del = async () => {
    const ok = await run(async () => { await api.deletePlan(id); await refresh(); });
    if (ok) onClose();
  };

  return (
    <Sheet title={isNew ? '添加行程' : '编辑行程'} onBack={onClose} backLabel="取消" action={
      <button type="button" className="link" disabled={busy || latestPlan !== null}
        onClick={() => void save()}>{isNew ? '添加' : '保存'}</button>
    }>
      {latestPlan ? (
        <div className="form-conflict" ref={feedback} tabIndex={-1}>
          <p role="alert">{error || '行程已有更新'}。你填写的内容还在。</p>
          <div className="row">
            <button type="button" className="btn small" disabled={busy} onClick={() => loadLatest(latestPlan)}>载入最新内容</button>
            <button type="button" className="btn small" disabled={busy}
              onClick={() => void save(latestPlan.version)}>用我的填写保存</button>
          </div>
        </div>
      ) : error && <div className="form-error" ref={feedback} tabIndex={-1} role="alert">{error}</div>}

      <TripDayField trip={snap.trip} value={day} onChange={setDay} />

      <label className="field">
        <span>时间</span>
        <input type="time" value={time} onChange={(e) => setTime(e.target.value)} placeholder="待定" />
      </label>

      <label className="field req">
        <span>标题</span>
        <input ref={titleInput} value={title} aria-invalid={titleError || undefined}
          aria-describedby={titleError ? titleErrorId : undefined}
          onChange={(e) => {
            setTitle(e.target.value);
            if (e.target.value.trim()) setTitleError(false);
          }} placeholder="去哪里、做什么" maxLength={LIMITS.planTitle} />
        {titleError && <span className="field-error" id={titleErrorId} role="alert">标题不能为空</span>}
      </label>

      <label className="field">
        <span>地点</span>
        <input value={place} onChange={(e) => setPlace(e.target.value)} placeholder="具体地址或地标" maxLength={LIMITS.planPlace} />
      </label>

      <label className="field">
        <span>备注</span>
        <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={LIMITS.planNote} />
      </label>

      <label className="field">
        <span>状态</span>
        <Pills value={status} options={STATUS_OPTS} onChange={setStatus} label="行程状态" />
      </label>

      {!isNew && (
        <>
          <p className="muted small" style={{ marginTop: 24 }}>
            {who(snap, plan.createdBy)} 创建于 {fmtTime(plan.createdAt)}
            {plan.updatedBy !== plan.createdBy && ` · ${who(snap, plan.updatedBy)} 改于 ${fmtTime(plan.updatedAt)}`}
          </p>
          <ConfirmButton label="删除这条行程" confirmLabel="确定删除" onConfirm={del} disabled={busy} />
        </>
      )}
    </Sheet>
  );
}
