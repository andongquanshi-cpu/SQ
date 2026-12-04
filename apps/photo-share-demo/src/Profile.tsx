// 个人页：改 PIN、退出登录
import { useState } from 'react';
import { api } from './api.ts';
import { DiaryIcon, FrogIcon, Sheet, useAction } from './ui.tsx';
import { TokoPostmark } from './TokoPostmark.tsx';
import wordmark from './assets/tokotoko.svg';
import type { Account } from '../shared/types.ts';
import './profile.css';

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
    <Sheet title="我的账号" onBack={onClose} className="journal-sheet account-sheet">
      <section className="travel-pass" aria-label="TokoTOko 旅行证">
        <div className="pass-header">
          <img src={wordmark} width={108} height={28} alt="TokoTOko" />
          <span>旅行证 <small lang="en">TRAVEL PASS</small></span>
        </div>
        <div className="pass-holder">
          <span className="account-tag-stub"><FrogIcon scene="idle" size={58} /></span>
          <div className="pass-name">
            <span>旅行人</span>
            <h2>{account.name}</h2>
          </div>
        </div>
        <div className="pass-bottom" aria-hidden="true">
          <span>TokoTOko Travel Club</span>
          <TokoPostmark />
        </div>
      </section>

      <button type="button" className="account-edit" disabled={busy} onClick={() => setChangingPin(true)}>
        <span>修改 PIN</span><DiaryIcon name="arrow" />
      </button>
      <button type="button" className="link danger account-logout" disabled={busy} onClick={logout}>
        退出登录
      </button>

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
    <Sheet className="journal-sheet account-sheet account-pin" title="修改 PIN" onBack={onClose} backLabel="取消" action={
      <button type="button" className="link" disabled={busy} onClick={save}>保存</button>
    } z={6}>
      <label className="field req">
        <span>现在的 PIN</span>
        <input type="password" inputMode="numeric" pattern="[0-9]*" value={current} onChange={(e) => setCurrent(e.target.value)} maxLength={8} />
      </label>

      <label className="field req">
        <span>新 PIN（4–8 位数字）</span>
        <input type="password" inputMode="numeric" pattern="[0-9]*" value={newPin} onChange={(e) => setNewPin(e.target.value)} maxLength={8} />
      </label>

      {error && <p className="error" role="alert">{error}</p>}

      <p className="muted small account-pin-note">
        改完后已经登录的设备不会退出，下次登录时用新 PIN。
      </p>
    </Sheet>
  );
}
