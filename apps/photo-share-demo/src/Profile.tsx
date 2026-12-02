// 个人页：改 PIN、退出登录
import { useState } from 'react';
import { api } from './api.ts';
import { Sheet, useAction, Avatar } from './ui.tsx';
import type { Account } from '../shared/types.ts';

export function Profile({ account, onClose, onSignedOut }: {
  account: Account;
  onClose: () => void;
  onSignedOut: () => void;
}) {
  const [changingPin, setChangingPin] = useState(false);
  const { busy, error, run } = useAction();

  const logout = async () => {
    if (await run(async () => { await api.logout(); })) onSignedOut();
  };

  return (
    <Sheet title="我的" onBack={onClose}>
      <div className="profile-header">
        <Avatar name={account.name} me />
        <h2 style={{ marginTop: 12 }}>{account.name}</h2>
      </div>

      <div className="settings-list">
        <button className="settings-item" disabled={busy} onClick={() => setChangingPin(true)}>
          <span>修改 PIN</span>
          <span className="muted">›</span>
        </button>
        <button className="settings-item link danger" disabled={busy} onClick={logout}>
          退出登录
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {changingPin && <ChangePinSheet onClose={() => setChangingPin(false)} />}
    </Sheet>
  );
}

function ChangePinSheet({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [newPin, setNewPin] = useState('');
  const { busy, error, setError, run } = useAction();

  const save = async () => {
    if (!/^\d{4,8}$/.test(newPin)) {
      setError('新 PIN 是 4–8 位数字');
      return;
    }
    const ok = await run(async () => { await api.changePin(current, newPin); });
    if (ok) onClose();
  };

  return (
    <Sheet title="修改 PIN" onBack={onClose} backLabel="取消" action={
      <button className="link" disabled={busy} onClick={save}>保存</button>
    } z={6}>
      <label className="field req">
        <span>现在的 PIN</span>
        <input type="password" inputMode="numeric" pattern="[0-9]*" value={current} onChange={(e) => setCurrent(e.target.value)} maxLength={8} />
      </label>

      <label className="field req">
        <span>新 PIN（4–8 位数字）</span>
        <input type="password" inputMode="numeric" pattern="[0-9]*" value={newPin} onChange={(e) => setNewPin(e.target.value)} maxLength={8} />
      </label>

      {error && <p className="error">{error}</p>}

      <p className="muted small" style={{ marginTop: 16 }}>
        改完后已经登录的设备不会退出，下次登录时用新 PIN。
      </p>
    </Sheet>
  );
}
