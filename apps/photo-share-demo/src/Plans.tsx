// 行程页：日期条 + 按天分组的行程列表 + 添加行程
import { useState } from 'react';
import { allDays, dayName, daySub, sortPlans, who, defaultPlanDay } from './trip.ts';
import { Empty, Sheet, Pills, ConfirmButton, useAction, errorText, conflictOf, fmtTime } from './ui.tsx';
import { api, newId } from './api.ts';
import type { PlanItem, PlanStatus, TripSnapshot } from '../shared/types.ts';

const STATUS_OPTS = [
  { value: 'plan' as const, label: '计划' },
  { value: 'done' as const, label: '完成' },
  { value: 'cancel' as const, label: '取消' },
];

export function Plans({ snap, addingDay, onAdded }: { snap: TripSnapshot; addingDay: number | null; onAdded: () => void }) {
  const [day, setDay] = useState(defaultPlanDay(snap.trip));
  const [editing, setEditing] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // 从首页"写计划"进来时自动打开新建表单
  if (addingDay !== null) {
    setCreating(true);
    setDay(addingDay);
    onAdded();
  }

  const items = sortPlans(snap.plans.filter((p) => p.day === day));
  const open = editing ? snap.plans.find((p) => p.id === editing) ?? null : null;

  return (
    <div className="page">
      <div className="day-tabs">
        {allDays(snap.trip).map((d) => (
          <button key={d} type="button" className={d === day ? 'active' : ''} onClick={() => setDay(d)}>
            <span className="day-main">{dayName(snap.trip, d)}</span>
            {daySub(snap.trip, d) && <span className="day-sub">{daySub(snap.trip, d)}</span>}
          </button>
        ))}
      </div>

      {items.length === 0 && <Empty title="还没有安排" hint="点右下角加号添加行程" />}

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

      <button className="fab" onClick={() => setCreating(true)} aria-label="添加行程">+</button>

      {open && <PlanEdit snap={snap} plan={open} onClose={() => setEditing(null)} />}
      {creating && <PlanEdit snap={snap} plan={null} day={day} onClose={() => setCreating(false)} />}
    </div>
  );
}

function PlanEdit({ snap, plan, day: initDay, onClose }: {
  snap: TripSnapshot; plan: PlanItem | null; day?: number; onClose: () => void;
}) {
  const isNew = !plan;
  const [day, setDay] = useState(plan?.day ?? initDay ?? 1);
  const [time, setTime] = useState(plan?.time ?? '');
  const [title, setTitle] = useState(plan?.title ?? '');
  const [place, setPlace] = useState(plan?.place ?? '');
  const [note, setNote] = useState(plan?.note ?? '');
  const [status, setStatus] = useState<PlanStatus>(plan?.status ?? 'plan');
  const { busy, error, setError, run } = useAction();

  const save = async () => {
    if (!title.trim()) {
      setError('标题不能为空');
      return;
    }
    const ok = await run(async () => {
      const input = { day, time: time.trim(), title: title.trim(), place: place.trim(), note: note.trim(), status };
      if (isNew) {
        await api.createPlan(newId(), input);
      } else {
        await api.updatePlan(plan.id, input, plan.version).catch((e) => {
          const cur = conflictOf<PlanItem>(e);
          if (cur) {
            setDay(cur.day);
            setTime(cur.time);
            setTitle(cur.title);
            setPlace(cur.place);
            setNote(cur.note);
            setStatus(cur.status);
          }
          throw e;
        });
      }
    });
    if (ok) onClose();
  };

  const del = async () => {
    const ok = await run(async () => { await api.deletePlan(plan!.id); });
    if (ok) onClose();
  };

  return (
    <Sheet title={isNew ? '添加行程' : '编辑行程'} onBack={onClose} backLabel="取消" action={
      <button className="link" disabled={busy} onClick={save}>{isNew ? '添加' : '保存'}</button>
    }>
      <label className="field">
        <span>日期</span>
        <Pills value={day} options={allDays(snap.trip).map((d) => ({ value: d, label: dayName(snap.trip, d) }))} onChange={setDay} label="选择日期" />
      </label>

      <label className="field">
        <span>时间</span>
        <input type="time" value={time} onChange={(e) => setTime(e.target.value)} placeholder="待定" />
      </label>

      <label className="field req">
        <span>标题</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="去哪里、做什么" maxLength={60} />
      </label>

      <label className="field">
        <span>地点</span>
        <input value={place} onChange={(e) => setPlace(e.target.value)} placeholder="具体地址或地标" maxLength={100} />
      </label>

      <label className="field">
        <span>备注</span>
        <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={500} />
      </label>

      <label className="field">
        <span>状态</span>
        <Pills value={status} options={STATUS_OPTS} onChange={setStatus} label="行程状态" />
      </label>

      {error && <p className="error">{error}</p>}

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
