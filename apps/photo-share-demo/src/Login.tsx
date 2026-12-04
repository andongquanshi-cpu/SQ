import { useState, type FormEvent } from 'react';
import { api } from './api.ts';
import { LIMITS } from '../shared/limits.ts';
import type { Account } from '../shared/types.ts';
import { DiaryIcon, TripFrog } from './ui.tsx';
import wordmark from './assets/tokotoko.svg';
import './login.css';

const METHODS = [
  { value: 'beta', title: '用内测码注册', hint: '注册后可以自己新建旅行。' },
  { value: 'room', title: '用房间邀请码注册', hint: '填写房主发来的邀请码，注册后直接加入这趟旅行。' },
] as const;

export function Login({ onDone }: { onDone: (account: Account, roomId: string | null) => void }) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [access, setAccess] = useState<'beta' | 'room'>('beta');
  const [codes, setCodes] = useState({ beta: '', room: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (creating) {
        const { account, roomId } = await api.register(name.trim(), pin, access, codes[access].trim());
        onDone(account, roomId);
      } else {
        onDone(await api.login(name.trim(), pin), null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : creating ? '注册失败' : '登录失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="auth-page">
      <header className="auth-heading">
        <TripFrog size={68} />
        <h1 id="auth-title"><img src={wordmark} width="218" height="56" alt="TokoTOko" /></h1>
      </header>
      <form className="login" aria-label={creating ? '注册 TokoTOko' : '登录 TokoTOko'} onSubmit={submit}>
        {creating && <h2>注册账号</h2>}
        <label className="auth-field">昵称<input value={name} onChange={(e) => setName(e.target.value)} maxLength={LIMITS.userName} autoComplete="username" required /></label>
        <label className="auth-field"><span>PIN <small>（4–8 位数字）</small></span>
          <input value={pin} onChange={(e) => setPin(e.target.value)} inputMode="numeric" pattern="[0-9]{4,8}" maxLength={8}
            type="password" autoComplete={creating ? 'new-password' : 'current-password'} required />
        </label>
        {creating && (
          <>
            <fieldset className="register-methods" disabled={busy}>
              <legend>注册方式</legend>
              {METHODS.map(({ value, title, hint }) => (
                <label className="register-method" key={value}>
                  <input type="radio" name="register-method" value={value} checked={access === value}
                    aria-label={title} aria-describedby={`register-method-${value}`}
                    onChange={() => { setAccess(value); setError(''); }} />
                  <strong>{title}</strong>
                  <span className="muted small" id={`register-method-${value}`}>{hint}</span>
                </label>
              ))}
            </fieldset>
            <label className="auth-field">{access === 'beta' ? '内测码' : '房间邀请码'}
              <input value={codes[access]} onChange={(e) => {
                const value = e.target.value;
                setCodes((previous) => ({ ...previous, [access]: value }));
                setError('');
              }} inputMode={access === 'room' ? 'numeric' : undefined} autoCapitalize="none" disabled={busy} required />
            </label>
          </>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <button type="submit" className="btn primary journal-ink-button auth-submit" disabled={busy}>
          {busy ? '请稍候…' : creating ? '注册' : '登录'}<DiaryIcon name="arrow" />
        </button>
        <button type="button" className="link auth-switch" disabled={busy} onClick={() => { setError(''); setCreating(!creating); }}>
          <DiaryIcon name={creating ? 'person' : 'envelope'} size={16} />
          <span>{creating ? '已有账号，去登录' : '用内测码或房间邀请码注册'}</span>
        </button>
      </form>
    </main>
  );
}
