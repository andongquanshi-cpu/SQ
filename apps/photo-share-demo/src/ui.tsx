// 各页面共用的小组件：蛙蛙、头像、整页弹层、选项按钮、二次确认按钮、空状态。
import { useEffect, useState, type ReactNode } from 'react';
import { ApiFailure } from './api.ts';
import { initial } from './trip.ts';

export type FrogMood = 'happy' | 'sleepy' | 'wow' | 'cheer';

/** 手绘风的小青蛙：圆鼓鼓的身体、两个眼睛包、粗黑描边。表情用在空状态、成功提示这些地方。 */
export function Frog({ mood = 'happy', size = 96 }: { mood?: FrogMood; size?: number }) {
  return (
    <svg className="frog" width={size} height={Math.round(size * 0.75)} viewBox="0 0 120 90" aria-hidden="true">
      <path className="frog-body" d="M12 78 C10 58 18 40 30 34 C30 22 48 18 52 30 C56 28 64 28 68 30 C72 18 90 22 90 34 C102 40 110 58 108 78 Q60 84 12 78 Z" />
      {mood === 'sleepy' ? (
        <>
          <path className="frog-line" d="M35 32 Q41 37 47 32" />
          <path className="frog-line" d="M73 32 Q79 37 85 32" />
        </>
      ) : (
        <>
          <circle className="frog-ink" cx="41" cy="32" r="4.5" />
          <circle className="frog-ink" cx="79" cy="32" r="4.5" />
        </>
      )}
      {mood === 'wow' && <ellipse className="frog-ink" cx="60" cy="58" rx="5.5" ry="6.5" />}
      {mood === 'cheer' && <path className="frog-ink" d="M46 53 Q60 72 74 53 Z" />}
      {(mood === 'happy' || mood === 'sleepy') && <path className="frog-line" d="M48 55 Q60 65 72 55" />}
      <ellipse className="frog-blush" cx="29" cy="56" rx="6" ry="3.5" />
      <ellipse className="frog-blush" cx="91" cy="56" rx="6" ry="3.5" />
    </svg>
  );
}

export function Avatar({ name, me, empty }: { name?: string; me?: boolean; empty?: boolean }) {
  return <span className={`av${me ? ' me' : ''}${empty ? ' empty' : ''}`}>{empty ? '+' : initial(name ?? '')}</span>;
}

/** 盖住整个屏幕的一页：详情、编辑都用它。左上角返回，右上角可以放一个操作。 */
export function Sheet({ title, onBack, backLabel = '返回', action, children, z }: {
  title: string; onBack: () => void; backLabel?: string; action?: ReactNode; children: ReactNode; z?: number;
}) {
  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-label={title} style={z ? { zIndex: z } : undefined}>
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

/** 删除、作废这类操作：点第一下变成"确定"和"算了"，4 秒内不点就恢复。 */
export function ConfirmButton({ label, confirmLabel, onConfirm, disabled }: {
  label: string; confirmLabel: string; onConfirm: () => void; disabled?: boolean;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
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

export function Empty({ title, hint, mood = 'sleepy' }: { title: string; hint?: string; mood?: FrogMood }) {
  return (
    <div className="empty">
      <Frog mood={mood} size={92} />
      <p className="empty-title">{title}</p>
      {hint && <p className="muted small">{hint}</p>}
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
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return ok;
}

export function fmtTime(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}
