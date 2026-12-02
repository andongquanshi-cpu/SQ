import { useState, type FormEvent } from 'react';
import { api } from './api.ts';
import { LIMITS } from '../shared/limits.ts';
import type { Account } from '../shared/types.ts';

const METHODS = [
  { value: 'beta', title: '用内测码注册', hint: '适合拿到内测码，想自己创建旅行本的人。' },
  { value: 'room', title: '用房间邀请码注册', hint: '适合收到同行邀请，想加入对方旅行本的人。' },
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
    <form className="login" onSubmit={submit}>
      <h1>{creating ? '注册旅行本' : '旅行本'}</h1>
      <label>昵称<input value={name} onChange={(e) => setName(e.target.value)} maxLength={LIMITS.userName} autoComplete="username" required /></label>
      <label>PIN（4–8 位数字）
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
          <label>{access === 'beta' ? '内测码' : '房间邀请码'}
            <input value={codes[access]} onChange={(e) => {
              const value = e.target.value;
              setCodes((previous) => ({ ...previous, [access]: value }));
            }} inputMode={access === 'room' ? 'numeric' : undefined} autoCapitalize="none" disabled={busy} required />
          </label>
        </>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <button className="btn primary" disabled={busy}>{busy ? '请稍候…' : creating ? '注册' : '登录'}</button>
      <button type="button" className="link" disabled={busy} onClick={() => { setError(''); setCreating(!creating); }}>
        {creating ? '已有账号，去登录' : '用内测码或房间邀请码注册'}
      </button>
    </form>
  );
}
