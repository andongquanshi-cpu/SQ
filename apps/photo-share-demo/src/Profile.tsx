// 个人页：改 PIN、退出登录
import { useState } from 'react';
import { api } from './api.ts';
import { Sheet, useAction, Avatar } from './ui.tsx';
import type { TripSnapshot } from '../shared/types.ts';

export function Profile({ snap, onClose, onSignedOut }: {
  snap: TripSnapshot;
  onClose: () => void;
  onSignedOut: () => void;
}) {
  const [changingPin, setChangingPin] = useState(false);

  const logout = async () => {
    await api.logout().catch(() => undefined);
    onSignedOut();
  };

  return (
    <Sheet title="我的" onBack={onClose}>
      <div className="profile-header">
        <Avatar name={snap.me.name} me />
        <h2 style={{ marginTop: 12 }}>{snap.me.name}</h2>
        <p className="muted small">加入于 {new Date(snap.me.joinedAt).toLocaleDateString('zh-CN')}</p>
      </div>

      <div className="settings-list">
        <button className="settings-item" onClick={() => setChangingPin(true)}>
          <span>修改 PIN</span>
          <span className="muted">›</span>
        </button>
        <button className="settings-item link danger" onClick={logout}>
          退出登录
        </button>
      </div>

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
