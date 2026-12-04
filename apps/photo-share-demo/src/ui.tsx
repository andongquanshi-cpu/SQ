// 各页面共用的小组件：蛙蛙、头像、整页弹层、选项按钮、二次确认按钮、空状态。
import { useEffect, useState, type ReactNode } from 'react';
import type { TripInfo } from '../shared/types.ts';
import { ApiFailure } from './api.ts';
import { allDays, dayFull, initial } from './trip.ts';
import './frog-art.css';

export type FrogScene = 'idle' | 'depart' | 'map' | 'camera' | 'receipt' | 'rest';

const frogPositions: Record<FrogScene, string> = {
  idle: '0% 0%',
  depart: '50% 0%',
  map: '100% 0%',
  camera: '0% 100%',
  receipt: '50% 100%',
  rest: '100% 100%',
};

export function FrogIcon({ scene, size = 38 }: { scene: FrogScene; size?: number }) {
  return <span className="frog-icon" aria-hidden="true" data-frog-scene={scene}
    style={{ width: size, backgroundPosition: frogPositions[scene] }} />;
}

/** 只在品牌入口播放，点青蛙可重播，其他页面的功能图标保持静止。 */
export function TripFrog({ size = 40 }: { size?: number }) {
  const [play, setPlay] = useState(0);
  return (
    <button className="trip-frog" type="button" aria-label="让小青蛙跳两步"
      onClick={() => setPlay(n => n + 1)}>
      <span className="trip-frog-step" key={play}><FrogIcon scene="depart" size={size} /></span>
    </button>
  );
}

const diaryIconPaths = {
  person: <>
    <path d="M15.5 8.1a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0Zm-10 11c.3-3.4 2.8-5.1 6.5-5.1s6.2 1.8 6.6 5.1" />
  </>,
  settings: <>
    <path d="m9.9 4 .6 2.2 2.7-.1.7-2.1 2.6 1.1-.5 2.1 1.8 1.8 2.1-.5 1 2.8-1.8 1.2.1 2.5 1.6 1.3-1.6 2.5-2.1-.7-2 1.1-.2 2.1h-3l-.4-2.1-2.1-1.1-2 .8-1.7-2.3 1.5-1.6-.1-2.4-1.7-1.1 1-2.7 2 .4 1.8-1.7-.5-2.1Z" />
    <circle cx="12.1" cy="12.7" r="2.6" />
  </>,
  plus: <path d="m12 5-.1 14M5 12.1l14-.1" />,
  arrow: <path d="M3.5 12.8q6-1.2 16-1M14 6.7l6.2 5.1-5.5 6" />,
  envelope: <path d="M2.5 5.5q8-.7 19 .2l-.7 13-18.2-.3ZM3.6 6.4l8.3 7 8.5-6.9" />,
  pin: <><path d="M19 9.7c0 4.7-5.7 10.1-7.1 11.2C10.3 19.5 5 14.4 5 9.7a7 7 0 0 1 14 0Z" /><circle cx="12" cy="9.6" r="2.2" /></>,
};

export function DiaryIcon({ name, size = 18 }: { name: keyof typeof diaryIconPaths; size?: number }) {
  return (
    <svg className="diary-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {diaryIconPaths[name]}
    </svg>
  );
}

export function Avatar({ name, me, empty }: { name?: string; me?: boolean; empty?: boolean }) {
  return <span className={`av${me ? ' me' : ''}${empty ? ' empty' : ''}`}>{empty ? '+' : initial(name ?? '')}</span>;
}

/** 盖住整个屏幕的一页：详情、编辑都用它。左上角返回，右上角可以放一个操作。 */
export function Sheet({ title, onBack, backLabel = '返回', action, children, z, className }: {
  title: string; onBack: () => void; backLabel?: string; action?: ReactNode; children: ReactNode; z?: number; className?: string;
}) {
  return (
    <div className={className ? `sheet ${className}` : 'sheet'} role="dialog" aria-modal="true" aria-label={title} style={z ? { zIndex: z } : undefined}>
      <header className="sheet-head">
        <button type="button" className="link" onClick={onBack}>‹ {backLabel}</button>
        <h2>{title}</h2>
        <span className="sheet-action">{action}</span>
      </header>
      <div className="sheet-body">{children}</div>
    </div>
  );
}

export interface Option<T extends string | number> { value: T; label: string }

export function TripDayField({ trip, value, onChange }: {
  trip: TripInfo; value: number; onChange: (day: number) => void;
}) {
  return (
    <label className="field">
      <span>日期</span>
      <select value={value} onChange={(event) => onChange(Number(event.target.value))}>
        {allDays(trip).map((day) => <option key={day} value={day}>{dayFull(trip, day)}</option>)}
      </select>
    </label>
  );
}

/** 一排单选按钮，比如币种、谁付的、怎么分。 */
export function Pills<T extends string | number>({ value, options, onChange, label }: {
  value: T; options: Option<T>[]; onChange: (v: T) => void; label: string;
}) {
  return (
    <div className="pills" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** 点第一下进入"待确认"，4 秒内不点第二下就恢复。 */
function useArmed() {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  return [armed, setArmed] as const;
}

/** 删除、作废这类操作：点第一下变成"确定"和"算了"，4 秒内不点就恢复。 */
export function ConfirmButton({ label, confirmLabel, onConfirm, disabled }: {
  label: string; confirmLabel: string; onConfirm: () => void; disabled?: boolean;
}) {
  const [armed, setArmed] = useArmed();
  if (!armed) {
    return <button type="button" className="btn wide danger-line" disabled={disabled} onClick={() => setArmed(true)}>{label}</button>;
  }
  return (
    <div className="confirm-row">
      <button type="button" className="btn danger" disabled={disabled} onClick={() => { setArmed(false); onConfirm(); }}>{confirmLabel}</button>
      <button type="button" className="btn" onClick={() => setArmed(false)}>算了</button>
    </div>
  );
}

/** 列表行里的小号版本：文字按钮，点一下变成红色的"确定…"。 */
export function InlineConfirm({ label, confirmLabel, onConfirm, disabled }: {
  label: string; confirmLabel: string; onConfirm: () => void; disabled?: boolean;
}) {
  const [armed, setArmed] = useArmed();
  return armed ? (
    <button type="button" className="link small danger" disabled={disabled} onClick={() => { setArmed(false); onConfirm(); }}>{confirmLabel}</button>
  ) : (
    <button type="button" className="link small" disabled={disabled} onClick={() => setArmed(true)}>{label}</button>
  );
}

export function Empty({ title, scene }: { title: string; scene: FrogScene }) {
  return (
    <div className="toko-empty">
      <FrogIcon scene={scene} size={72} />
      <p>{title}</p>
    </div>
  );
}

export function errorText(e: unknown, fallback = '操作失败，再试一次'): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

/** 版本冲突时服务器返回的现在的内容；不是冲突返回 null。 */
export function conflictOf<T>(e: unknown): T | null {
  return e instanceof ApiFailure && e.code === 'conflict' && e.current ? (e.current as T) : null;
}

/** 表单提交：管"正在提交"和错误文字。fn 抛错时把错误显示出来，返回 false。 */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (fn: () => Promise<void>): Promise<boolean> => {
    setBusy(true);
    setError('');
    try {
      await fn();
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

/** 复制文字。现在是 http 地址，浏览器不给用剪贴板接口，就退回老办法。 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (window.isSecureContext && navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 退回下面的办法
  }
  const ta = document.createElement('textarea');
  const previousFocus = document.activeElement;
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.focus({ preventScroll: true });
  ta.select();
  ta.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  if (previousFocus instanceof HTMLElement) previousFocus.focus({ preventScroll: true });
  return ok;
}

export function fmtTime(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}
