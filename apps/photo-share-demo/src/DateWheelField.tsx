import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from 'react';
import { isDateKey, localDateKey, weekday } from '../shared/days.ts';
import './date-wheel.css';

const ROW = 42;
const FIRST_YEAR = 100; // 与 shared/days.ts 可接受的四位年份一致。
const lastDay = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
const nearest = (node: HTMLDivElement, min: number, max: number) => clamp(min + Math.round(node.scrollTop / ROW), min, max);
const dateKey = (year: number, month: number, day: number) =>
  [String(year).padStart(4, '0'), String(month).padStart(2, '0'), String(day).padStart(2, '0')].join('-');

function Wheel({ unit, min, max, value, onChange, wheel }: {
  unit: string; min: number; max: number; value: number; onChange: (n: number) => void;
  wheel: RefObject<HTMLDivElement | null>;
}) {
  // 年份只绘制当前位置附近的行，保留完整的滚动范围。
  const first = Math.max(min, value - 40);
  const last = Math.min(max, value + 40);
  useLayoutEffect(() => {
    const node = wheel.current!;
    // 手指滑动时保留浏览器的惯性；只有初始化、按键或日期联动时才主动定位。
    if (nearest(node, min, max) !== value || node.scrollTop > (max - min) * ROW) {
      node.scrollTop = (value - min) * ROW;
    }
  }, [wheel, value, min, max]);

  const select = (n: number) => {
    const next = clamp(n, min, max);
    onChange(next);
    if (next >= first && next <= last) wheel.current!.scrollTop = (next - min) * ROW;
  };
  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const current = nearest(event.currentTarget, min, max);
    const keys: Record<string, number> = {
      ArrowUp: current - 1, ArrowDown: current + 1, PageUp: current - 10, PageDown: current + 10, Home: min, End: max,
    };
    if (!Object.hasOwn(keys, event.key)) return;
    event.preventDefault();
    select(keys[event.key]);
  };
  return (
    <div className="date-wheel" ref={wheel} role="spinbutton" tabIndex={0} aria-label={unit}
      aria-valuemin={min} aria-valuemax={max} aria-valuenow={value} aria-valuetext={value + unit}
      onKeyDown={keyDown} onScroll={(event) => {
        const next = nearest(event.currentTarget, min, max);
        if (next !== value) onChange(next);
      }}>
      <div className="date-wheel-track" aria-hidden="true" style={{ height: (max - min + 5) * ROW }}>
        {Array.from({ length: last - first + 1 }, (_, i) => {
          const n = first + i;
          const distance = clamp(n - value, -3, 3);
          return (
            <div key={n} data-value={n} className="date-wheel-row" data-selected={n === value}
              style={{ top: (n - min + 2) * ROW }} onClick={() => select(n)}>
              <span style={{ transform: `perspective(260px) rotateX(${-distance * 20}deg)` }}>{n}{unit}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function CalendarWheels({ value, label, onAccept, onCancel }: {
  value: string; label: string; onAccept: (key: string) => void; onCancel: () => void;
}) {
  const [date, setDate] = useState(() => (isDateKey(value) ? value : localDateKey()).split('-').map(Number));
  const [year, month, day] = date;
  const yearWheel = useRef<HTMLDivElement>(null);
  const monthWheel = useRef<HTMLDivElement>(null);
  const dayWheel = useRef<HTMLDivElement>(null);
  const change = (part: number, n: number) => setDate((previous) => {
    const next = [...previous];
    next[part] = n;
    next[2] = Math.min(next[2], lastDay(next[0], next[1]));
    return next;
  });
  const done = () => {
    // 用户可以在惯性滚动还没停止时点完成，按此刻中心线对应的日期确认。
    const y = nearest(yearWheel.current!, FIRST_YEAR, 9999);
    const m = nearest(monthWheel.current!, 1, 12);
    const d = nearest(dayWheel.current!, 1, lastDay(y, m));
    onAccept(dateKey(y, m, d));
  };

  return (
    <div className="date-wheel-panel" style={{ '--date-row': ROW + 'px' } as CSSProperties}>
      <div className="date-wheel-bar">
        <button type="button" className="link" onClick={onCancel}>取消</button>
        <h2>{label}</h2>
        <button type="button" className="link" onClick={done}>完成</button>
      </div>
      <div className="date-wheel-columns">
        <Wheel unit="年" wheel={yearWheel} min={FIRST_YEAR} max={9999} value={year} onChange={(n) => change(0, n)} />
        <Wheel unit="月" wheel={monthWheel} min={1} max={12} value={month} onChange={(n) => change(1, n)} />
        <Wheel unit="日" wheel={dayWheel} min={1} max={lastDay(year, month)} value={day} onChange={(n) => change(2, n)} />
      </div>
      <div className="date-wheel-foot">
        <span className="muted small">{year}年{month}月{day}日 · {weekday(dateKey(year, month, day))}</span>
        <button type="button" className="link" onClick={() => onAccept('')}>清空</button>
      </div>
    </div>
  );
}

export function DateWheelField({ label, name, value, onChange, invalid }: {
  label: string; name: string; value: string; onChange: (key: string) => void; invalid?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const description = useId();
  const [open, setOpen] = useState(false);
  const close = () => dialog.current?.close();
  return (
    <>
      <button type="button" name={name} value={value} className="date-wheel-trigger" aria-haspopup="dialog" aria-expanded={open}
        aria-label={label} aria-describedby={description} aria-invalid={invalid} onClick={() => {
          dialog.current?.showModal();
          setOpen(true);
        }}>
        <span id={description} className={value ? undefined : 'muted'}>{value ? `${value} · ${weekday(value)}` : '选择日期'}</span>
        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="5" width="18" height="16" rx="3" />
          <path d="M7 3v4m10-4v4M3 10h18m-13 5h2" />
        </svg>
      </button>
      <dialog ref={dialog} className="date-wheel-dialog" aria-label={label}
        onClose={(event) => { if (!event.currentTarget.open) setOpen(false); }}
        onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
        {open && <CalendarWheels value={value} label={label} onCancel={close} onAccept={(key) => { onChange(key); close(); }} />}
      </dialog>
    </>
  );
}
