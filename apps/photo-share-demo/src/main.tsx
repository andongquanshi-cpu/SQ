import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, ApiFailure, roomApi } from './api.ts';
import { Login } from './Login.tsx';
import { Album } from './Album.tsx';
import { MyTrips } from './MyTrips.tsx';
import { useUpdateCheck } from './useUpdateCheck.ts';
import type { Account, TripSnapshot } from '../shared/types.ts';
import './styles.css';
import './journal-surface.css';

type Boot = { kind: 'loading' } | { kind: 'signedOut' } | { kind: 'error'; message: string } |
  { kind: 'ready'; account: Account; initialRoom: string | null };

function App() {
  const [boot, setBoot] = useState<Boot>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const request = new AbortController();
    api.me(request.signal).then((account) => {
      if (!request.signal.aborted) setBoot({ kind: 'ready', account, initialRoom: null });
    }).catch((e: unknown) => {
      if (request.signal.aborted) return;
      if (e instanceof ApiFailure && e.status === 401) setBoot({ kind: 'signedOut' });
      else setBoot({ kind: 'error', message: e instanceof Error ? e.message : '加载失败' });
    });
    return () => request.abort();
  }, [attempt]);

  const signedOut = useCallback(() => setBoot({ kind: 'signedOut' }), []);

  let screen;
  switch (boot.kind) {
    case 'loading':
      screen = <div className="center muted" role="status">加载中…</div>;
      break;
    case 'error':
      screen = (
        <div className="center">
          <p className="error" role="alert">{boot.message}</p>
          <button className="btn" onClick={() => {
            setBoot({ kind: 'loading' });
            setAttempt((n) => n + 1);
          }}>重试</button>
        </div>
      );
      break;
    case 'signedOut':
      screen = <Login onDone={(account, initialRoom) => setBoot({ kind: 'ready', account, initialRoom })} />;
      break;
    case 'ready':
      screen = <SignedIn key={boot.account.id} account={boot.account} initialRoom={boot.initialRoom} onSignedOut={signedOut} />;
      break;
  }
  return <><UpdateBanner />{screen}</>;
}

function SignedIn({ account, initialRoom, onSignedOut }: {
  account: Account;
  initialRoom: string | null;
  onSignedOut: () => void;
}) {
  const [roomId, setRoomId] = useState(initialRoom);
  if (!roomId) return <MyTrips account={account} onOpen={setRoomId} onSignedOut={onSignedOut} />;
  return <OpenTrip key={roomId} roomId={roomId} onBack={() => setRoomId(null)} onSignedOut={onSignedOut} />;
}

function OpenTrip({ roomId, onBack, onSignedOut }: { roomId: string; onBack: () => void; onSignedOut: () => void }) {
  const [snap, setSnap] = useState<TripSnapshot | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    roomApi(roomId).snapshot(request.signal).then((result) => {
      if (!request.signal.aborted) setSnap(result);
    }).catch((e: unknown) => {
      if (request.signal.aborted) return;
      if (e instanceof ApiFailure && e.status === 401) onSignedOut();
      else setError(e instanceof Error ? e.message : '旅行本加载失败');
    });
    return () => request.abort();
  }, [roomId, onSignedOut, attempt]);

  if (snap) return <Album initial={snap} onBack={onBack} onSignedOut={onSignedOut} />;
  return (
    <div className="center">
      <button type="button" className="link" onClick={onBack}>‹ 我的旅行本</button>
      {error ? (
        <>
          <p className="error" role="alert">{error}</p>
          <button type="button" className="btn" onClick={() => { setError(''); setAttempt((n) => n + 1); }}>重试</button>
        </>
      ) : <p className="muted" role="status">加载旅行本…</p>}
    </div>
  );
}

/** 服务器上有新版本时，顶部出现一条提示，点一下刷新页面。 */
function UpdateBanner() {
  const hasUpdate = useUpdateCheck();
  if (!hasUpdate) return null;
  return (
    <button className="update-banner" onClick={() => location.reload()}>
      有新版本，点一下更新
    </button>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
